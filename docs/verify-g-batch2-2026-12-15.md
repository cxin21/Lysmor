# 第二批（plan-g §6）独立复验报告 · 蓝军第三位
> **文档状态：historical（历史证据，非当前规范）** · 当前有效设计见 [DESIGN-INDEX.md](DESIGN-INDEX.md)

- 日期：2026-12-16（Asia/Shanghai）
- 范围：`docs/plan-g-2026-12-15.md` §6 第二批 9 项
- 原则：只读仓库；状态类实验全部在临时数据根（`LYSMOR_DATA_DIR` + `FISH_ROOT` 指向临时目录）完成，未重启/未杀现役服务、未改 app.asar、未 git reset；本文件是唯一写入。
- 环境：Windows，MSYS bash，`py -3`（Python 3.11.9），`node v22.23.4`；临时根位于 `C:/Users/Administrator/AppData/Local/Temp/lysmor-verify/`（实验后已删除）。

## 一、总表

| 编号 | 结论 | 命令（摘要） | 关键输出 | 判断 |
| --- | --- | --- | --- | --- |
| D-05 | VERIFIED | 读 `services.ps1`、`重启并验证.cmd`；`Get-CimInstance Win32_Process` 查 8791 进程链；`tail data/logs/behavior_arbiter.jsonl` | fish pid 30016 的父 cmd（pid 68596）命令行含 `set FISH_ROOT=...&& set LYSMOR_OUTCOME_ENABLED=1&& set LYSMOR_OUTCOME_APPLY=1`；最新 startup `at=1797378334`（07:45:34）`outcome_enabled:true,outcome_apply:true` | 文件写了 + 现役进程真拿到；`重启并验证.cmd` 只在鱼脑未运行时注入（已运行则跳过，不追溯） |
| D-08 | VERIFIED | 隔离根 `py-3 d08.py`（`_life_health_check` + stub `Handler.do_GET`）；现役 `cat life_health.json`、`curl /api/system-alert` | ①ok `reasons:[]`；②`life_state 已 601 秒未更新`；③`主动性循环连续失败 3 次`；降级时 alert `active:true,status:degraded`，ok `active:false`；现役 `{"status":"ok"}` + `/api/system-alert` `active:false` | 三分支与读取口径一致（`status != ok` 才报警）；ok 响应 `at:0`、循环卡死时检查器不跑（另见发现） |
| A#23 | VERIFIED | 读 `houseviz/server.py` `_logline`/`_loop`；`tail .logs/houseviz.log`；隔离根实跑 `_loop` 注入 tick 异常 | `[house] 2026-12-16 07:31:46 大平层服务 …` 等 6 行全带时标；`awk` 统计首条时标后非时标行=0；注入 3 次失败只出 `tick failed ×1` 1 条 + `tick 恢复（此前连续失败 3 次）`，均带时标 | 首条必记（`n==1` 即打），第 60 次再记；不丢首条 |
| F-07 | VERIFIED | 隔离加载 `initiative_engine`/`initiative_chat_policy`；`evaluate.__defaults__`；22:20/22:35/07:50/08:40 双门对比；先改 policy 常量再导入 engine | defaults `(None, 22.5, 8.5)` == policy `22.5/8.5`；改 policy 为 23.25/7.75 后 defaults 跟着变；22:20 eligible/state_driven；22:35 quiet/quiet；07:50 quiet/quiet；08:40 eligible/state_driven；时刻用小数小时 22.5833 | 默认值确从 policy 导入；分钟精度生效；四时刻两门一致 |
| D-06 | VERIFIED（含未覆盖失败模式） | 隔离临时根 `d06.py` 两轮 + 还原队列/游标重放；垃圾库/不可写路径；现役只读 sqlite | 首轮 video 1 + dsh 1（count 2）；二轮 0 写 count 2；还原后重放 written 0/skipped 1+1 count 2；`_insert` 同 id True→False；db 不可开 left=1 队列在；垃圾 db 后游标仍 0；现役 19 行（dsh_turn 3 / video_dialog 1 / standalone_chat 15），队列 `[]`，游标 `{"line":3}` | 验收项全过；另发现 `INSERT OR IGNORE` 吞非重复约束错误、批次中途异常游标前进丢行（见发现） |
| D-03 | VERIFIED | 隔离根 `d03.py`：`life_tick.apply_events` + `standalone_webchat._apply_mood_events`（含 persist 故障注入） | water_drink thirst 1.0→0.6；fridge_meal hunger 0.9→0.4；`self_play+foo` applied=0 状态不变；首跑 3 条历史事件状态不变游标 `{"line":3}`；追加 1 条只应用该条（thirst 0.6，hunger 0.9，oxytocin None）游标 4；persist 失败游标停 4、重试后到 5 | 六项全过；白名单含 `thirst/hunger` 字段，事件若自带同名字段会与专用减量叠加（当前生产者不带） |
| F-03 | VERIFIED | 隔离 `life_tick.integrate` 复算 | `-0.6` 30min=`-0.486397`；24h=`-2.5e-05`（`==0.0` 为 False 且 `<0`）；half_life=5943.974s；公式 `v*0.5^(dt/hl)`；`+0.4`@30min=`0.324265`；旧式 `_clamp(-0.6)=0.0` 对照 | 负号保留、24h 是真衰减到接近 0 而非被裁成 0；下游 engine/mood_prompt_core 均为 `[-1,1]` 不二次裁符号 |
| 运行时事件日志 | VERIFIED（隔离；现役未出现该文件） | 隔离根 `rlog.py` 调 `_self_care_once('drink')` 与字段冲突测试 | `{"t":...,"kind":"self_care","action":"drink","hunger":0.9,"thirst":0.3,"energy":0.5}`；传 `kind='evil',t=999` 后 `kind` 仍为 `probe_event`、`t` 未被覆盖 | `_rlog` 与记录结构成立；现役 `data/logs/runtime_events.jsonl` 不存在，现役端到端无证据（仅隔离） |
| E-01/E-03 | PARTIAL | 插件目录 `node build.mjs && node --test tests/`；隔离 `LYSMOR_COMPANION_DIR` 假宿主真调 `apply()`/pre-step；临时副本变异与截断注入 | 原始 59/59 绿；E-03：turn1 追加 1、turn2 追加 0（去重生效）；临时副本 `if (false)` 后 turn2 追加 1，但测试仍 58/59（与基线同，唯一失败为环境项）；截断：注入超长文本后消息 1512 字（1500+suffix 12）带「状态摘要过长已截断」；E-01：前缀非理智→开理智，pre-step 注入 0 条 volatile（`index.js:223 if (!st.bound \|\| st.rational) return decision`）；身份锚/模式更正两条 runtime 可达 | ②③与 E-03 行为成立；①「理智模式 volatile 带 RATIONAL_PROMPT」在现役接线不可达，单测只测 `buildVolatileText`；变异负控不使任何用例变红（去重无测试覆盖）；安装版 DSH 每步重算 section，E-01「冻结前缀」前提不成立 |

## 二、逐条证据

### 1. D-05（VERIFIED）

- 代码：`dsh-plugin/lysmor-companion/scripts/services.ps1` fish 服务项 `Env=('set FISH_ROOT=' + ... + '&& set LYSMOR_OUTCOME_ENABLED=1&& set LYSMOR_OUTCOME_APPLY=1')`；`Start-Detached` 拼成 `cmd.exe /c cd /d "..." && set PYTHONUTF8=1&& ... && set LYSMOR_DATA_DIR=...&& set FISH_ROOT=...&& set LYSMOR_OUTCOME_ENABLED=1&& set LYSMOR_OUTCOME_APPLY=1&& "python.exe" -X utf8 "standalone_webchat.py"`。
- 现役进程链（只读）：

```text
pid 30016 (python standalone_webchat.py), CreationDate 2026/12/16 7:45:33
parent pid 68596 cmd.exe:
cmd.exe /c cd /d "D:\DSH-PLUGIN\Lysmor\runtime\fish_runtime\lifekernel" && set PYTHONUTF8=1&& set PYTHONIOENCODING=utf-8&& set LYSMOR_DATA_DIR=D:\DSH-PLUGIN\Lysmor\data&& set FISH_ROOT=D:\DSH-PLUGIN\Lysmor\runtime\fish_runtime&& set LYSMOR_OUTCOME_ENABLED=1&& set LYSMOR_OUTCOME_APPLY=1&& "...\python.exe" -X utf8 "standalone_webchat.py" >> "...\fish.log" 2>&1
```

- 生效证据（不是文件里写了）：`runtime/fish_runtime/lifekernel/standalone_webchat.py:933` `_proactive_loop` 启动时 `_blog({... "outcome_enabled": _outcome_enabled(), "outcome_apply": os.environ.get("LYSMOR_OUTCOME_APPLY","0")=="1"})`；`outcome_tracker.enabled()` 读 `LYSMOR_OUTCOME_ENABLED`。日志：

```text
1797347153 (12-15 23:05:53Z) startup outcome_enabled:false outcome_apply:false   # 旧进程
1797377511 (07:31:51) true/true
1797378104 (07:41:44) true/true
1797378221 (07:43:41) true/true
1797378334 (07:45:34) true/true   # 与现役 pid 30016 启动 07:45:33 一一对应
```

- `重启并验证.cmd`：只在 `netstat :8791` 未监听分支里 `set "LYSMOR_OUTCOME_ENABLED=1"`、`set "LYSMOR_OUTCOME_APPLY=1"` 后 `start ... standalone_webchat.py`（环境变量由子进程继承），未显式重置 `FISH_ROOT`（脚本以 `/D lifekernel` 为 cwd，`ROOT` 由 `__file__` 推出，仍指向 runtime/fish_runtime；`LYSMOR_DATA_DIR` 已显式 set）。**限制**：若 8791 已在监听，脚本 `goto dsh` 直接跳过，不会重启/不会给现役进程补 env。

### 2. D-08（VERIFIED）

- 代码：`standalone_webchat.py` `_write_life_health` 原子写 `{at,status,reasons}`；`_life_health_check` 60s 节流、`age>300` 加 `life_state 已 N 秒未更新`、`_HEALTH["loop_fails"]>=3` 加 `主动性循环连续失败 N 次`、`status = ok|degraded`、`status != _HEALTH["status"] or status == "ok"` 时写；`/api/system-alert` 读 `LIFE_HEALTH_FILE`，仅 `status != "ok"` 时 `active:true`（text 优先 `ERROR_REPORT.txt`，否则拼 reasons）。
- 隔离脚本输出（`PYTHONUTF8=1 py -3 d08.py <temp>`）：

```text
CASE1_fresh {"at": ..., "status": "ok", "reasons": []}
CASE2_stale {"status": "degraded", "reasons": ["life_state 已 601 秒未更新"]}
CASE3_fails {"status": "degraded", "reasons": ["主动性循环连续失败 3 次"]}
CASE4_alert_degraded 200 {"active": true, "at": ..., "status": "degraded", "text": "LifeKernel 状态异常：主动性循环连续失败 3 次"}
CASE5_alert_ok 200 {"active": false, "at": 0, "status": "ok", "text": ""}
CASE6_inside_window (t+30s) status stays ok   # 60s 节流生效
CASE6_after_window (t+61s) status degraded
CASE7_missing_state degraded reasons ["life_state 不可读：..."]
```

- 现役：`data/lifekernel/out/life_health.json` = `{"at":1797378453.5781395,"status":"ok","reasons":[]}`；`curl http://127.0.0.1:8791/api/system-alert` = `{"active":false,"at":0,"status":"ok","text":""}`。
- 备注：ok 分支回 `at:0`（不暴露心跳时间）；`_life_health_check` 只在 `_proactive_loop` 内调用，循环若**卡死**（不抛异常）健康检查不再执行，文件会永远停在 ok。

### 3. A#23（VERIFIED）

- `_logline`：`print("[house] %s %s" % (time.strftime("%Y-%m-%d %H:%M:%S"), msg), flush=True)`；`_loop` 中失败计数 `_fails['n'] += 1; if (_fails['n'] == 1 or _fails['n'] % 60 == 0) _logline("tick failed ×%d: ...")`，成功时若计数>0 打恢复行并清零。
- 现役日志（`tail .logs/houseviz.log`）：

```text
[house] 2026-12-16 07:31:46 大平层服务 http://127.0.0.1:8007/
[house] 2026-12-16 07:41:39 大平层服务 http://127.0.0.1:8007/
[house] 2026-12-16 07:43:36 大平层服务 http://127.0.0.1:8007/
[house] 2026-12-16 07:45:29 大平层服务 http://127.0.0.1:8007/
[house] 2026-12-16 07:52:36 大平层服务 http://127.0.0.1:8007/
[house] 2026-12-16 07:53:35 大平层服务 http://127.0.0.1:8007/
# awk 取首条时标行之后，非时标行数 = 0
```

- 隔离根实跑 `_loop`（临时 `LYSMOR_DATA_DIR`，`HOUSE.tick` 注入 `RuntimeError`）输出：

```text
[house] 2026-12-16 07:57:00 tick failed ×1: RuntimeError: simulated tick failure
[house] 2026-12-16 07:57:06 tick 恢复（此前连续失败 3 次）
total lines: 2 timestamped: 2; failure lines: 1; first_failure_logged: True; no_unstamped: True
```

- 判断：连续失败聚合不会漏首条（第 1 次就记，之后每 60 次再记）；现役日志新行全带时标。

### 4. F-07（VERIFIED）

```text
policy QUIET_START/END = 22.5 8.5
engine evaluate.__defaults__ = (None, 22.5, 8.5)
defaults_match = True
time   engine.act engine.why   policy.allow policy.reason    agree
22:20  True       eligible     True         state_driven     True
22:35  False      quiet_hours  False        quiet_hours      True    (hour_frac=22.5833)
07:50  False      quiet_hours  False        quiet_hours      True    (hour_frac=7.8333)
08:40  True       eligible     True         state_driven     True    (hour_frac=8.6667)
23:30  False      quiet_hours  False        quiet_hours      True
# 来源验证：先 pol.QUIET_START=23.25 / QUIET_END=7.75 再导入 engine → defaults=(None, 23.25, 7.75)，引擎常量 23.25/7.75
```

- 对照：若小时被截断，22:35 会判 22<22.5 → 非静默；现用 `tm_hour + tm_min/60.0`，22:35 正确静默。

### 5. D-06（VERIFIED + 未覆盖发现）

隔离脚本（临时 `livingmemory.db` 按现役同 DDL、`documents.doc_id TEXT UNIQUE`）输出：

```text
res1 = {"video":{"ok":true,"written":1,"skipped":0,"left":0},"dsh":{"ok":true,"written":1,"skipped":0,"scanned":1}}
count_after_1 = 2; queue_after_1 = []; cursor_after_1 = {"line": 1, ...}
res2 = video written 0 / dsh written 0; count_after_2 = 2
# 强化幂等：还原队列 + 游标归 0 重放同输入
res3 = video written 0 skipped 1 / dsh written 0 skipped 1 scanned 1; count_after_3 = 2
rows = [('talk-20218e73cfe9','video_dialog'), ('dsh-16beaa92445e','dsh_turn')]
_insert(dup) 第一次 True 第二次 False，count=1
db 不可开 path_unwritable: video left=1, error=db_unavailable: unable to open database file, 队列文件原样在
垃圾 db: video error=insert_failed: file is not a database, 队列原样在; dsh error=dsh_turns_failed, cursor 保持 {"line":0}
```

现役只读：`documents` 19 行；`sources = [('dsh_turn',3),('standalone_chat',15),('video_dialog',1)]`；最新 4 行 created_at `2026-12-16 07:41:43`，metadata `source` 为 `dsh_turn`（3）与 `video_dialog`（1）；`data/video/pending_memories.json` = `[]`；`data/state/dsh_turns_cursor.json` = `{"line":3,...}`。

发现（探针，非验收项内）：

- **`INSERT OR IGNORE` 吞掉非 doc_id 冲突**：表加 `CHECK(length(text)<20)`，长文本行被当重复计入 `skipped`，`res.ok:true`、游标前进到 2，实际只写入 1 行，被丢的行不再重试。：`res = {"ok":true,"written":1,"skipped":1,"scanned":2}`，`cursor=2`，count=1。
- **批次中途异常丢行**：第一行 INSERT 成功（未 commit）、第二行被 trigger `RAISE(ABORT)` 打断 → `res={"ok":false,"written":1,"error":"dsh_turns_failed: boom"}`，`finally` 把游标写成 `{"line":1}`，但事务随连接关闭回滚，`documents count = 0`；下一轮从 line 1 开始，第 0 行永远丢。

### 6. D-03（VERIFIED）

隔离脚本（临时根，断言 `STATE/HOUSE_EVENTS/CURSOR` 均在临时根）输出：

```text
water_drink applied=1 thirst=0.6
fridge_meal applied=1 hunger=0.4
self_play+foo applied=0 state_unchanged=True
unknown_thing applied=0 state_unchanged=True
# 首次接入（无游标）文件预置 3 条历史事件
after first run state={"hunger":0.9,"thirst":1.0,"energy":0.5,...}  cursor={"line":3,...}
# 追加 1 条 water_drink
after append state thirst=0.6 hunger=0.9 oxytocin=None  cursor={"line":4,...}
# persist 故障注入
after failure cursor={"line":4,...} thirst=0.6
after retry   cursor={"line":5,...} thirst=0.2
```

- 备注：`_EVENT_FIELDS` 含 `hunger/thirst`，若某 `water_drink` 事件同时携带 `thirst` 字段，会与专用 -0.40 叠加；当前 houseviz/video 生产者只写 `{"type", "t", "why"}`，暂不触发。

### 7. F-03（VERIFIED）

```text
input_valence_at_dt0 = -0.6
30min = -0.486397 (negative=True)
24h   = -2.5e-05 (exactly_zero=False, negative=True)
half_life_sadness = 5943.974s (1.6511h)
30min formula factor = 0.8106619400 -> -0.6*f = -0.4863971640
24h   formula factor = 0.0000421027 -> -0.6*f = -0.0000252616
+0.4 @30min = 0.324265
_clamp(-0.6) = 0.0        # 旧式默认下限 0 的负控
_clamp(-0.6,-1,1) = -0.6
# 连续 5 次 30min 读取符号均保持负
```

- 公式：`valence' = clamp(valence * 0.5^(dt / half_life('sadness', importance, rumination, resilience)), -1, 1)`，半衰期不是 24h，24h 时 `0.5^14.535 ≈ 4.21e-5`，故是真实衰减到接近 0 而非被裁为 0。

### 8. 运行时事件日志（VERIFIED，隔离；现役无文件）

```text
ISOLATED rlog = <temp>/logs/runtime_events.jsonl
self_care_once(drink) = True; state thirst 1.0 -> 0.3
record: {"t":1797378695.172,"kind":"self_care","action":"drink","hunger":0.9,"thirst":0.3,"energy":0.5}
_rlog('probe_event', kind='evil', t=999, action='x', value=3) -> {"t":...,"kind":"probe_event","action":"x","value":3}  # kind/t 不被覆盖
```

- 现役 `data/logs/` 只有 `behavior_arbiter.jsonl / ops_events.jsonl / vision_gateway.jsonl`，无 `runtime_events.jsonl`；`documents` 07:41:43 的 4 条写入没有对应 `memory_consolidate` runtime event，现役该日志端到端未取证（隔离成立）。

### 9. E-01 / E-03（PARTIAL）

**原始命令与结果**（`dsh-plugin/lysmor-companion`）：

```text
node build.mjs && node --test tests/
# src/*.js 与 lib/*.js 全部 cmp 相同，build 不改内容
1..59  # tests 59  pass 59  fail 0
```

**E-03 行为（假宿主真加载 lib/index.js，`LYSMOR_COMPANION_DIR` 指临时目录）**：

```text
turn1 volatile appended: 1
turn2 volatile appended: 0     # prev.hash === hash 去重生效
# 截断（临时副本给 buildVolatileText 追加 'X'.repeat(2000)）：
volatile messages appended = 1; text length = 1512; tail="...\n（状态摘要过长已截断）"; endsWith marker = true
# 1512 = 1500 + 12 个字符的截断标记：消息实际略超 1500
```

**变异负控**：在临时副本 `src/index.js` 与 `lib/index.js` 把 `if (prev && prev.hash === hash) return decision` 改为 `if (false) return decision`：

```text
# 变异副本 node --test tests/
# tests 59  pass 58  fail 1
# 唯一失败：workbench.test.mjs "roots.repo 应等于插件所在仓库根"（临时副本路径导致，与变异无关）
# 基线（还原后的副本）同为 pass 58 fail 1（同一环境项）
# 探针：变异副本 turn1 appended 1, turn2 appended 1  -> 去重确被变异破坏
```

→ **负控没有让任何仓库用例变红**：跨轮同指纹去重无测试覆盖（59 条里只有 `buildVolatileText` 与 `textFingerprint` 单测）。

**E-01 代码与运行时**：

- `src/section.js::buildVolatileText`：`st.rational` 时返回 `[RATIONAL_PROMPT, 说明]`，不带 snapshot/life/memory（单测断言无状态标记，通过）；未绑定时补 `compactPersonaAnchor`；`opts.prefixMode?.rational` 且当前非理智时加「模式更正」；一致态不补。
- `src/index.js:223`：pre-step 开头 `if (!st.bound || st.rational) return decision` → **理智会话根本不会调用 `buildVolatileText`**。
- 假宿主实测：

```text
=== A. 前缀冻结时非理智 -> 中途开理智 ===
sectionA includes RATIONAL_PROMPT: false len: 1309
pre-step messages: 0 volatile: 0
volatile includes RATIONAL_PROMPT: false
=== B. 前缀未绑定 -> 中途绑定 ===
pre-step messages: 1 volatile: 1; has identity anchor: true
=== C. 前缀理智 -> 中途关理智 ===
pre-step messages: 1 volatile: 1; has mode correction: true
```

- 另查安装版 DSH（只读解析 `D:/DSH/resources/app.asar` 中 `@deepseek-ai/dsh-system-prompt/lib/index.js` 与 loop 代码）：`Agent.preStep` 每步 `await this.loopCtx.systemPrompt.assemble({...agent...})`；`SystemPrompt.assemble()` 每步对每个 section 执行 `typeof section.text === 'function' ? section.text(context) : section.text`，并通过 `assembleSystemAdmission` 以 replace 更新变化了的 section。因此计划里「宿主按会话冻结、compaction 才重取」的前提在安装版不成立：`/rational` 切换后下一步 section 文本即变并被宿主准入；同时插件 `sectionMode` 每步都被 section 回调刷新为当前值，②③ 两个「前缀与本轮不一致」的补偿在现役宿主不会触发（仅在单测里生效）。

## 三、发现与定性

1. **E-01 ① 是死路径**：`buildVolatileText` 的理智分支只在单测里执行；实际 pre-step 对 `st.rational` 早退，且安装版 DSH 每步重算 section。功能上 /rational 仍能通过 section 生效，但「volatile 带 RATIONAL_PROMPT」这一交付断言与现网行为不符，59/59 对该条无判别力。
2. **E-03 去重无测试覆盖**：变异后仓库用例零变红；只有自写探针能测出。若后人改坏 `prev.hash` 逻辑，CI 全绿。
3. **D-06 两个未覆盖损失面**：`INSERT OR IGNORE` 吞 CHECK/NOT NULL 等非唯一冲突并把行计为 skipped；DSH 轮次中途异常时 `finally` 无条件写游标 → 已回滚的先行丢失且不重试。
4. **D-08 无法发现循环卡死**：健康写方与检查都在 `_proactive_loop` 内，循环死锁/阻塞不抛异常时不会降级；ok 分支 `at:0` 也丢了新鲜度。
5. **D-05 启动脚本缺口**：`重启并验证.cmd` 只在鱼脑未运行时注入 env，已运行时什么都不做；用户按此脚本「重启」不会把旧进程换成带 env 的新进程。

## 四、三项结论

- **最不可信的一条**：**E-01 ①**（理智模式 volatile 带 RATIONAL_PROMPT）——59/59 全绿是靠 `buildVolatileText` 单测撑的；真实 pre-step 对 `st.rational` 早退（注入 0 条），且安装版 DSH 每步重算 section，E-01 的「冻结前缀」前提与实现均未在现网路径验证。
- **建议返工的一条**：**D-06 的 DSH 轮次写入**——`consume_dsh_turns` 在 `finally` 里无条件以当前 `start` 写游标、`INSERT OR IGNORE` 吞非重复约束错误；建议只在 `commit()` 成功后推进游标（失败不推进/丢弃已回滚部分的行），并只吞 doc_id 唯一冲突（先查重或捕获 IntegrityError 细分）。
- **你认为仍会静默失败的一条路径**：**D-08 的循环卡死**——`_life_health_check` 只在 `_proactive_loop` 的 while 体内被调用；一旦 `_life_state_tick`/LLM/文件 IO 阻塞（不抛异常），检查器与 300s 新鲜度判断都不再运行，`life_health.json` 永远停在上一次 ok，`/api/system-alert` 保持 `active:false`，正是 D-08 想防的「挂死永远绿灯」；可见的只是心跳 `at` 停在旧值（而 ok 响应还把它丢了：`at:0`）。

## 五、清理

临时根 `C:/Users/Administrator/AppData/Local/Temp/lysmor-verify/`（含各 `root_*`、`plugin-mut`、`repo-copy` junction、`state_*`、解析产物）已在实验后删除。仓库只读，未改动代码/配置/数据；`node build.mjs` 前后 `src/*.js` 与 `lib/*.js` 逐字节相同。