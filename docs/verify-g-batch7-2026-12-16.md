# G 批第 7 批复验报告（独立验证者 / 蓝军）
> **文档状态：historical（历史证据，非当前规范）** · 当前有效设计见 [DESIGN-INDEX.md](DESIGN-INDEX.md)

- 复验时间：2026-12-16 10:00–10:11（本机 Asia/Shanghai 时钟）
- 工作目录：`D:\DSH-PLUGIN\Lysmor`
- 边界：运行时只读取证；未执行 git reset/checkout/clean；未 kill 8791/51049；未修改 `runtime/fish_runtime/llm_config.json`；临时探针只写入 `.tmp-verify/`。
- 并发改动提醒：复验期间仓库被其他执行者持续修改（`initiative_engine.py` 10:02:37、`behavior_arbiter.py` 10:03:59、`standalone_webchat.py` 10:09:57；8791 进程在 10:03:22、10:06:50 两次重启；新增 `tests/test_behavior_arbiter.py`、`tests/test_proactive_content_gate.py`）。下列最终判定基于 10:10 之后的树；关键文件 md5 见文末。

## 结论总览

| 项 | 判定 | 结论 |
| --- | --- | --- |
| 1) F-16 被忽略不再受伤 | **VERIFIED** | IGNORED 只剩行为乘子；`REPLY_WINDOW=21600.0`；三处判定均显式传入它；`feedback('ignored')` 无负性情绪键；`tests.test_outcome_tracker` 8/8 OK；现役 `LYSMOR_OUTCOME_ENABLED=1` 且 `LYSMOR_OUTCOME_APPLY=1`。附 3 条残留/风险（见 §1.4、§5）。 |
| 2) F-15 单一门槛 | **VERIFIED** | engine 第 52 行从 `initiative_chat_policy` 导入常量、hour 保留小数；08:15 / 22:45 两刻 engine 与 policy 同为 `quiet_hours`；gate 已无 300s stale 分支，`state_age_sec=99999 + potential_action=True` 放行。 |
| 3) F-18 召回时效×重要性 | **VERIFIED** | `lexical × 0.995^age_hours × (0.5+importance)`，只作用于 `source==memory`，sqlite 错只告警；正反两向探针排名反转；6/6 测试 OK；现役 recall 返回正常。 |
| 4) 回归 | **PARTIAL** | Python 25 个测试模块全绿、9 端口 + `/api/system-alert` 200、llm_config md5 前后一致；但插件 `node --test` 首次观测到 **72/74（2 failed）**，随后 6 次连续 74/74，属一次不可复现抖动（与 8791 重启时段重叠）。 |

**计数：VERIFIED 3 条 / PARTIAL 1 条 / FAILED 0 条。**

## 1) F-16 被忽略不再受伤

### 1.1 源码事实

- `runtime/fish_runtime/lifekernel/proactive_outcome.py`
  - L80–85 注释明确写出依据：F-16（2026-12-16，research-c §3.3.5 硬点），「没被回不是被伤害」；以前 `sadness +0.04 / cortisol +0.03 / loneliness +0.02`，把被忽略变成委屈来源，是研究禁止的内疚诱导燃料。
  - L86–89 `IGNORED` 分支只有 `next_chat_multiplier: 0.75`、`next_silent_multiplier: 1.20`，**没有** sadness/cortisol/loneliness。
  - L32、L44 仍保留 `reply_window: float = 600.0` 与 `_num(reply_window, 600.0)` 默认值（见 §1.4 残留）。
- `runtime/fish_runtime/lifekernel/outcome_tracker.py`
  - L17 `REPLY_WINDOW = 6 * 3600.0`（21600.0）。
  - 三处判定都使用它：L122 `expires_at = float(now) + REPLY_WINDOW`；L135 `on_user` 传 `reply_window=REPLY_WINDOW`；L154 `expire` 比较 `now - sent > REPLY_WINDOW` 且 L156 再传 `reply_window=REPLY_WINDOW`。
  - 该文件内无残留 `600.0`（L15 注释提到「原为 600s」）。

### 1.2 自算输出（临时探针）

`proactive_outcome.feedback('ignored')` 实际返回（完整 dict）：

```json
{"status":"ignored","next_chat_multiplier":0.75,"next_silent_multiplier":1.2}
```

- `negative_keys_present = []`；`all_keys = ["next_chat_multiplier", "next_silent_multiplier", "status"]`。
- `preview_state(state, 'ignored')` 的 `before = {}`，`after` 与输入一致（sadness 0.2 / cortisol 0.3 / loneliness 0.4 均未变），`applied=False`。
- 6 小时生命周期模拟（临时目录 + `LYSMOR_OUTCOME_APPLY=1`）：`mark_pending(1000.0)` 得 `expires_at - sent_at = 21600.0`；`expire(22601.0)` 后 pending 被清空，日志 `status=ignored`、`suggested_feedback` 仅两个乘子；`_write_apply_event` 落盘事件仅 `{type, t, status, intent, id, by}`，无情绪数值字段。

### 1.3 测试与现役开关

`py -3 -m unittest tests.test_outcome_tracker -v` 输出 8 条全 OK，其中：

- `test_ten_minutes_is_not_ignored`（L39）锁「601 秒不算忽略」：`expire(1000.0 + 601)` 后 pending 仍存在。
- `test_expire_after_six_hours_is_ignored`（L46）锁超过 `REPLY_WINDOW` 才算 ignored。
- `test_ignored_carries_no_emotional_penalty`（L56）锁「ignored 无情绪惩罚」：sadness/cortisol/loneliness 均不出现，且 chat 乘子 <1、silent 乘子 >1；REPLIED 仍有正性反馈。

现役链路：`dsh-plugin/lysmor-companion/scripts/services.ps1` L42 的 fish 服务 Env 含 `set LYSMOR_OUTCOME_ENABLED=1&& set LYSMOR_OUTCOME_APPLY=1`。实测 8791 当前进程（PID 23648，10:06:50 启动）父 cmd.exe（PID 60788）命令行确实包含 `set LYSMOR_OUTCOME_ENABLED=1&& set LYSMOR_OUTCOME_APPLY=1`；启动脚本与运行时一致。

### 1.4 F-16 残留与风险

1. **残留默认值**：`proactive_outcome.classify` 的默认 `reply_window=600.0` 未同步。全仓 `classify(` 调用方只有 `outcome_tracker.py` 的 L134、L156，两处都显式传 `REPLY_WINDOW`，所以现役行为是 6h；但任何直接调用 `classify` 而不传窗口的代码/测试会回到 10 分钟语义，属埋雷（建议把默认值改为 21600 或去掉默认）。
2. **APPLY 事件实际不改状态**：`life_tick.apply_events` 白名单包含 `proactive_feedback`（life_tick.py L200），但 outbox 事件没有数值字段，探针实测 `life_tick_apply_events_applied = 0`，sadness/cortisol/loneliness 等 delta 全 0。也就是说 `LYSMOR_OUTCOME_APPLY=1` 写的是一条「只供日志/面板」的事件，真正改变她行为的是 arbiter 通过 `OUTCOME_TRACKER.last_status()` / `recent_ignored_count()` 读 `proactive_outcome.jsonl` 拿到的乘子。注意：REPLIED 的正性反馈（oxytocin +0.04 等）目前也不经这个事件进入 life_state。
3. **文案/研究口径不一致**：research-c §3.3.5 的 `cool_1` 写「3 h 内没有回复」，§3.4 的验证指标写「主动消息发出后 6 h 内用户回复比例」；代码注释取 6h 对齐 §3.4。且 §3.3.5 的退让阶梯里 `silent_48`（连续 2 条未回→48h）与 `silent_7d`（连续 3 条→7 天）没有显式定时锁，只是 arbiter 乘子（`1-0.18n` 地板 0.25、silent +0.08×min(n,3)）加每日上限 1 条与 4h 最小间隔。需产品/研究口径确认。

### 1.5 她第一次主动消息后 6 小时内没回会发生什么

- 发送时：`_outcome_mark_pending(kind, now)`（standalone_webchat L1392）写入 pending，`expires_at = sent + 21600`。
- 循环每 30 秒调用 `_life_state_tick` → `_auto_sleep` → ... → `_outcome_expire(now)`（L1324）。
- 6 小时内用户回复：`on_user` 在 L2050 被调用，`classify` 判 REPLIED（601s 探针也判 replied），写 resolved 日志、clear pending。
- 超过 6 小时未回：`expire` 判 IGNORED，`proactive_outcome.jsonl` 写入 expired/ignored，`proactive_feedback` 事件写入 `data/state/mood_events.jsonl`（当前现役 APPLY=1 会写），pending 清除。
- 之后：`last_status()` 为 ignored；下次 arbiter 选择时 chat 权重 ×0.75、silent 权重 ×1.2，另有 `ignored_count` 连续计数使 chat 最多再乘 0.25、silent 加权；情绪无任何变化（life_tick applied=0，feedback 无情绪键）。她的行为表现是「更安静、下次更少主动」，不产生委屈/难过。
- 边界：若用户在刚过 6h、`expire` 循环尚未跑到的极短窗口内回复，`on_user` 会按 `user_replied_at - sent_at > window` 判 IGNORED 而不是 REPLIED；之后 pending 清理，迟到的回复不再被记为 replied。属低概率边界。

## 2) F-15 单一门槛

### 2.1 源码事实

- `runtime/fish_runtime/lifekernel/initiative_engine.py` L52：`from lifekernel.initiative_chat_policy import QUIET_START as _QS, QUIET_END as _QE`（try/except 兜底也为 22.5/8.5）。
- 同文件 L365：`hour = lt.tm_hour + lt.tm_min / 60.0`（保留小数）；L368/370 据此计算 quiet；L376 返回 `would_act_reason = "quiet_hours"`。
- `initiative_chat_policy.py` L16–17：`QUIET_START = 22.5`、`QUIET_END = 8.5`；L29 同样保留分钟小数；L23 `MAX_STATE_AGE = 0.0`（默认不做文件年龄拒绝）。
- `initiative_bridge.py` L98–122 的 `gate`：已无 300s `state_age` 分支；L116–119 的 F-15 注释明确说明以前用「状态文件 300 秒没被写→stale_state」整段封禁，现已与 policy 的 `MAX_STATE_AGE=0` 统一；现在只检查 `paused`、动作白名单、`potential_action` 与 `allowed_actions`。

### 2.2 08:15 与 22:45 两刻实测

构造同一份状态（thirst 0.9 触发 seek_water，energy 0.8，loneliness 0.2，asleep False，last_update=now-30），分别调用 `initiative_engine.evaluate` 与 `initiative_chat_policy.decide`：

| 时刻 | hour_local | engine would_act | engine reason | policy allow | policy reason | 旧 23–8 窗下的 engine |
| --- | --- | --- | --- | --- | --- | --- |
| 08:15 | 8.25 | false | quiet_hours | false | quiet_hours | true / eligible |
| 22:45 | 22.75 | false | quiet_hours | false | quiet_hours | true / eligible |

- 现役两处判词一致（都是 `quiet_hours`），不再出现「engine 说 eligible、policy 说 quiet_hours」的矛盾。旧 23–8 参数复算两刻 engine 都会放行，正是本次修复的判别力证据。
- 附加控制：`gate('drink', record, 'gate')` 且 `state_age_sec=99999`、`potential_action=True`、`intents=[seek_water]` 返回 `(True, 'initiative_allowed')`；把 `potential_action` 改为 False 的负控返回 `(False, 'no_potential_action')`，说明 stale 分支确实消失且真实阻断条件仍有效。`pause_file_exists=False`。

### 2.3 测试与接线注意

- `tests.test_initiative_bridge` 6/6 OK，`tests.test_initiative_policy` 4/4 OK（含 `test_default_does_not_reject_by_file_age`：`state_age_sec=10h` 默认仍 allow 且 reason 非 state_stale）。
- 静默判定的生产接线存在：`proactive_state.engine_decision` 调用 `initiative_bridge.read_decision` 与 `initiative_chat_policy.decide`，`standalone_webchat._engine_proactive_decision` 使用它。
- 但 `initiative_bridge.gate` 在整个仓库内**没有生产调用方**（仅 tests 与本次探针；`grep -rn 'initiative_bridge\|\.gate('` 命中只有 read_decision、test 和本探针）。现役 fish 命令行也未设置 `LYSMOR_INITIATIVE_TAKEOVER`，即 `gate()` 在现役走不到；这条修复目前是「API 已修、动作流未接」。不算本项失败（本项要求的行为已实测），但属于 §5 的接线提示。

## 3) F-18 召回时效×重要性

### 3.1 源码事实

- `memory_recall.py` L214 `_apply_recency_importance`：
  - 只收集 `ref.source == 'memory'` 且 memory_id 带冒号的 hits（L217）；graph/atoms 不处理（L246）。
  - L252–253：`recency = 0.995 ** age_h`、`weight = 0.5 + importance`；L254 `score = max(0.0, min(1.0, ref.score * recency * weight))`，即 `lexical × 0.995^age_hours × (0.5+importance)`。
  - `created_at` 解析失败按 age=0 处理；`metadata.importance` 缺省 0.5，异常回退 0.5。
  - 调用点 L364 外层 `try/except sqlite3.Error`（L365）只 `LOG.warning` 后按原字面分继续，不阻断召回（L363–366）。
- 仅 hybrid 分支调用它；`HybridMemoryProvider.recall`（L187）强制 `mode='hybrid'`。`chat_context.recall_memories_scored`（L46–57）走 Hybrid，`standalone_webchat.py` L417/429/490/502 使用它，所以现役聊天召回确实走该修正。直接调用 `SqliteMemoryProvider.recall(q)` 默认 `mode='fts'` 不会应用该修正（这是 API 口径，不是现役缺陷）。

### 3.2 隔离库两向探针

临时目录内建 `documents` + 三张 fts5 空表，写入两条同含「我面试」的记忆：`old-low`（14 天前，importance 0.3，文本「我面试没过，有点难受」）与 `new-high`（2 小时前，importance 0.8，文本「我面试过了，特别开心」），用 `SqliteMemoryProvider(..., mode='hybrid')` 查询「我面试」：

| 阶段 | 排名 1 | 分数 | 排名 2 | 分数 |
| --- | --- | --- | --- | --- |
| 正向（new-high 2h/0.8；old-low 14d/0.3） | memory:new-high | 0.514813 | memory:old-low | 0.059389 |
| 反向对照（对调两条 created_at） | memory:old-low | 0.316808 | memory:new-high | 0.096507 |

因子复核：0.995^2h=0.990025、0.995^336h=0.18559；`0.4×0.990025×1.3=0.514813`、`0.4×0.18559×0.8=0.059389`；对调后 `0.4×0.990025×0.8=0.316808`、`0.4×0.18559×1.3=0.096507`。排名随 created_at 反转，且与公式一致，证明排序确实受时间+重要性驱动，不是文本长度或插入序。

### 3.3 测试与现役库里查

- `py -3 -m unittest tests.test_recall_recency tests.test_memory_recall -v`：`Ran 6 tests ... OK`（recall_recency 3 条、memory_recall 3 条）。
- 其中 `test_memory_recall` 的 hybrid 用例缺 `documents` 表，日志输出 `召回时近度/重要性修正失败（按字面分返回）：no such table: documents`，测试仍 OK——这正是「出错只告警不阻断」的现场证据。
- 现役库只读 recall：`data/livingmemory/livingmemory.db` 查「面试」，返回 1 条：`memory:chat-18-80496194`，score **0.322198**（10:08 快照；10:02 为 0.322373，随时间衰减），文本「我：我今天面试没过，有点难受」；该文档 created_at `2026-12-14 14:59:48`、importance 0.5，按 `0.4×0.995^(≈43.2h)×1.0` 约为 0.322，吻合未改坏。

## 4) 回归

### 4.1 仓库根 Python 测试（逐个模块）

对 `tests/test_*.py` 逐个执行 `py -3 -m unittest <module>`（PYTHONUTF8=1/PYTHONIOENCODING=utf-8），最新一轮结果：`modules=25 failed=0 exitnonzero=0`，全部 `OK`。模块清单：

`test_behavior_arbiter`、`test_chat_context`、`test_gate`、`test_http_retry`、`test_initiative_bridge`、`test_initiative_engine_state`、`test_initiative_policy`、`test_kernel_event_queue`、`test_life_tick_closure`、`test_memory_recall`、`test_outcome_tracker`、`test_play_policy_derived`、`test_proactive_contact`、`test_proactive_content_gate`、`test_proactive_state`、`test_recall_recency`、`test_release_scripts`、`test_reply_and_openloop`、`test_security_paths`、`test_selfcare_sleep`、`test_standalone_llm_provider`、`test_standalone_prompt`、`test_static_safety`、`test_video_paths`、`test_video_text_utils`。

（`tests/test_outcome_tracker` 8 tests OK、`tests.test_recall_recency` 3 OK、`tests.test_memory_recall` 3 OK 均含在内。）

### 4.2 插件测试（dsh-plugin/lysmor-companion）

- 首次（约 10:03，与 8791 重启重叠）：`# tests 74 / # pass 72 / # fail 2`，未及保存失败用例名。
- 之后连续 6 次运行（log 文件 `plugin-tests.log`、`plugin-run-1..4.log`、`plugin-final.log`）：6 次全部 `# tests 74 / # pass 74 / # fail 0`。
- 参考：`tests/bridge.test.mjs` L270/290 直接依赖真实 8005/8791 端点（「服务在跑才执行」），首次 2 个失败极可能是 8791 进程在 10:03:22 重启的瞬时不可达，而不是插件代码回归；但失败名未留档，所以回归项按严格口径记 **PARTIAL（有 1 次不可复现抖动）**。

### 4.3 端口、接口与配置哈希

- 9 个服务端口 + 桌面 GUI：8002 OPEN、8003 OPEN、8005 OPEN、8006 OPEN、8007 OPEN、8009 OPEN、8010 OPEN、9455 OPEN、8791 OPEN；51049 OPEN。
- `GET http://127.0.0.1:8791/api/system-alert` → 200 `{"active": false, "at": 0, "status": "ok", "text": ""}`；`/api/health` → 200 `{"ok": true, "mode": "standalone", "port": 8791}`。8005 无该路由（404），该端点属 8791。
- `runtime/fish_runtime/llm_config.json` md5：复验开始 `08e7a751fa667b668af56ad14c76d82d`，结束仍为 `08e7a751fa667b668af56ad14c76d82d`（未改）。

### 4.4 现役 life_state 与入睡时间

- 10:10:35 读取 `data/lifekernel/state/life_state.json` 并用 `life_tick.integrate` 推演：`energy=0.312588`（raw baseline 约 0.3129；`last_update=1797387020`），`asleep=false`。
- `life_tick` 清醒消耗 `ENERGY_PER_HOUR=0.030/h`；`standalone_webchat._auto_sleep`（L1066–1079）在持久化状态 `energy <= 0.30` 时翻为 asleep。按 0.03/h 推算约 `(0.312588-0.30)/0.03 = 0.42h`，即 **约 2026-12-16 10:35:45** 跨过 0.30；活跃循环每 30s 落盘/检查，实际入睡时点约 **10:35–10:36**（前提：期间不被喂食/休息事件抬走；当前 REST_ENERGY_THRESHOLD=0.0，自动 rest 已停用）。
- 入睡后 `SLEEP_RECOVER_PER_HOUR=0.115/h`，从 0.30 回到 0.85 醒来需约 4.78h，若不受打扰约 **15:22** 醒。

## 5) 「看似修了其实没接线 / 半接线」清单

1. **outcome 的 APPLY 事件写而不入状态**：`_write_apply_event` 只写 `type=proactive_feedback/status/intent/id`，`life_tick.apply_events` 对该事件实跑 `applied=0`；连 REPLIED 的 oxytocin/loneliness 等正性 delta 也没有进入 life_state。现役真正生效的是 arbiter 从 `proactive_outcome.jsonl` 读 `last_status()` 得到的乘子。F-16 的「ignored 不加负性情绪」因此双保险成立，但别把 `LYSMOR_OUTCOME_APPLY=1` 理解成「反馈会写进她的情绪状态」。
2. **`proactive_outcome.classify` 默认仍为 600s**（proactive_outcome.py L32/44）。唯一调用方 outcome_tracker 已显式传 21600，现役无影响；但这是可复发的口径漂移点。
3. **退让阶梯未按 research §3.3.5 实现 48h/7d 锁**：只有 arbiter 乘子 + 每日 1 条 + 4h 间隔；§3.3.5 写 3h 触发 cool_1，代码窗取 §3.4 的 6h。
4. **`initiative_bridge.gate` 现役无调用方**：只有 tests/探针调用；现役未设 `LYSMOR_INITIATIVE_TAKEOVER`。F-15 的静默窗修复经 `proactive_state.engine_decision` 现役生效，但 gate 分支是潜在能力。
5. **插件测试依赖真实服务**：`bridge.test.mjs` 会探测 8791/8005；服务恰在重启时会红，造成本次首次 72/74。建议该类用例改用可控假服务，或在报告里显式标注「依赖现役服务」。

## 6) 复现命令与产物

- `py -3 -m unittest tests.test_outcome_tracker -v` → Ran 8 tests OK。
- `py -3 -m unittest tests.test_recall_recency tests.test_memory_recall -v` → Ran 6 tests OK。
- 逐个模块：`for f in tests/test_*.py; ... py -3 -m unittest "$m"` → 25 modules, failed=0。
- 插件：`cd dsh-plugin/lysmor-companion && node --test tests/` → 首次 72/74，随后 6 连 74/74。
- 临时探针与输出（均在 `.tmp-verify/`）：`probe-batch7.py` / `probe-batch7.out.json`、`probe-f18.py` / `probe-f18.json`、`probe-f16-lifecycle.py` / `probe-f16-lifecycle.json`、`final-snapshot.py` / `final-snapshot.json`、`alltests3.log`、`plugin-*.log`。
- 进程重启记录：8791 在 10:03:22（PID 79852）与 10:06:50（PID 23648）各起过一次；两者父 cmd 命令行均带 `LYSMOR_OUTCOME_ENABLED=1`、`LYSMOR_OUTCOME_APPLY=1`。51049 PID 73184 未动。

### 关键文件 md5（截至 2026-12-16 10:10:35）

| 文件 | md5 |
| --- | --- |
| runtime/fish_runtime/lifekernel/proactive_outcome.py | 19d9f5c0edb430e5e38d4441a6aa671e |
| runtime/fish_runtime/lifekernel/outcome_tracker.py | b53df6a78177c968eb248a4a16ab156c |
| runtime/fish_runtime/lifekernel/initiative_engine.py | a3e8e71bd0e2e866bc1a93101bb4fc88 |
| runtime/fish_runtime/lifekernel/initiative_chat_policy.py | f15e141ef4b20f1f0867cc9051f3410f |
| runtime/fish_runtime/lifekernel/initiative_bridge.py | 31c870818409904f6ec1a35e70a4cd72 |
| runtime/fish_runtime/lifekernel/memory_recall.py | 27a7e8cbbf4279e1b723c388111150b6 |
| runtime/fish_runtime/lifekernel/behavior_arbiter.py | df0a863b780bf71a537dcb84ab6ffdbf |
| runtime/fish_runtime/lifekernel/standalone_webchat.py | 5759050ae1c015684b4ed18b19a875d5 |
| runtime/fish_runtime/lifekernel/life_tick.py | 5e82666fe2d1d42e85f9506527ee513e |
| runtime/fish_runtime/llm_config.json | 08e7a751fa667b668af56ad14c76d82d |

说明：仓库在复验期间持续被修改，以上 md5 是本次报告取证时的快照；若后续文件再变，请以新 hash 重新复验。