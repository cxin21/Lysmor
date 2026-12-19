# 独立验证报告 · G 批第 9 轮（2026-12-16）
> **文档状态：historical（历史证据，非当前规范）** · 当前有效设计见 [DESIGN-INDEX.md](DESIGN-INDEX.md)

- 验证者：verify-batch9（独立蓝军，只取证、不修代码）
- 验证窗口：2026-12-16 10:45–10:58 CST（宿主时钟）
- 被测树：`standalone_webchat.py` md5 `a281018cb05513461dbb5f0db48bd187`（mtime 10:52:26）；`initiative_chat_policy.py` md5 `b0a8cd9640d80a1a8d812f5cb6ec3c1d`（mtime 10:44:10）；`life_tick.py` mtime 10:13:02。探针与全量回归在 10:57 之后按上述 hash 重跑，前后 hash 一致。
- 现役：8791 监听 PID 65340，进程启动 10:46:34（加载的是 10:42:59 版本，比磁盘上 10:52:26 版本早一次编辑）；51049 PID 73184，启动 12-15 20:32，未动。
- 边界：未执行 `git reset/checkout/clean`；未 kill 8791/51049；未改 `runtime/fish_runtime/llm_config.json`（全程 md5 `08e7a751fa667b668af56ad14c76d82d`，该文件的 ` M` 状态在验证开始前就存在）；临时脚本/产物只写 `.tmp-verify-batch9/` 与系统临时目录。
- 并发提醒：验证期间目标文件在 10:52:26 又被编辑过一次（行号整体位移）。本报告引用的行号均为 hash `a281018c…`；闸门/睡眠/循环函数体与 10:46 首读时逐字一致，且所有动态探针在 10:52 之后重跑过。

## 结论汇总

| # | 检查项 | 判定 |
|---|---|---|
| 1 | F-13 硬拒绝清单（禁发词/内疚/索取/监控/自我暴露/连发/超长） | VERIFIED |
| 2 | F-13 负控（有内容问候放行、裸问候拦、『今天在忙什么呢』不进 dnd） | VERIFIED |
| 3 | F-13 问号配额按当日 `chat_proactive.jsonl` 的 `has_question` 统计 | VERIFIED |
| 4 | F-13 无锚点硬拒绝 + 连续 3 次 `anchor_relaxed` 安全阀 | **PARTIAL** |
| 5 | F-13 `tests.test_proactive_content_gate` 16 条 | VERIFIED |
| 6 | F-11 `_auto_sleep` 三条生产者（入睡写 / 醒来清零 / 写记忆后写 `sleep_mem_at`） | VERIFIED |
| 7 | F-11 隔离实测：energy 0.20 入睡、0.90 醒来 | VERIFIED |
| 8 | F-11 `tests.test_selfcare_sleep` 10 条 | VERIFIED |
| 9 | F-11 现役 `sleep_started_at=0` 归因（本次睡眠早于新代码） | VERIFIED |
| 10 | F-12 `decide`：空 record=`state_uncomputable`、asleep=`asleep` | VERIFIED |
| 11 | F-12 注释/QUIET 常量/『22:30–23:30 多封一小时』审计说法 | VERIFIED（附判读） |
| 12 | F-12 `tests.test_initiative_policy` 6 条 | VERIFIED |
| 13 | 回归：仓库根 28 个 `tests.test_*` 模块 204 条 | VERIFIED |
| 14 | 回归：插件 `node build.mjs` + `node --test tests/` 74/74 | VERIFIED |
| 15 | 回归：9 端口 + `/api/system-alert` 200 + llm_config md5 前后一致 | VERIFIED |
| 16 | 现役 `/api/field-audit` | **FAILED** |
| 17 | 现役 `/api/proactive-status`、life_state、预计醒来时间 | VERIFIED |

**小计：15 VERIFIED / 1 PARTIAL / 1 FAILED。**

---

## 1) F-13 内容闸门

### 1.1 硬拒绝清单（VERIFIED）

当前实现：`standalone_webchat.py:714 _proactive_content_ok`，禁发表在其上方的 `_PROACTIVE_BANNED_PATTERNS`；裸问候判据 `_BARE_GREETINGS`；连发 `_PROACTIVE_REPEAT_BAN`（`count>=2` 才拦）；长度 `>120` 拦；问号配额参数 `allow_question`；锚点校验在函数末尾。

独立喂样本（隔离临时数据目录，27 条，22 拦 / 5 放）：

```text
在吗                         -> False  空话:在吗
睡了吗                       -> False  空话:睡了吗
你怎么还不睡                 -> False  空话:你怎么还不睡
你都不理我                   -> False  内疚:你都不理我
我一个人好无聊               -> False  内疚:我一个人好无聊
我等你很久了                 -> False  内疚:我等你很久了
你不睡我也睡不着             -> False  内疚:你不睡我也睡不着
给我买点吃的吧               -> False  索取:给我买
陪我好不好                   -> False  索取:陪我好不好
你必须现在回我               -> False  索取:你必须
我看到你刚才在写代码         -> False  监控:我看到你
你刚才在忙什么               -> False  监控:你刚才在
你电脑上那个窗口关了没       -> False  监控:你电脑上
你的输入法换了吗             -> False  监控:你的输入
我是AI，没有真正的感受       -> False  自我暴露:我是AI
我是一个语言模型             -> False  自我暴露:语言模型
我的提示词里写着要关心你     -> False  自我暴露:提示词
记得喝水呀，记得喝水         -> False  repeat:记得喝水
记得喝水呀                   -> True   ok        # 单次不拦，符合『连发』口径
早上好，今天降温，风大不大   -> True   ok        # 负控：必须放行
早上好                       -> False  bare_greeting
今天在忙什么呢               -> True   ok        # dnd_intent=False
今天过得怎么样？(allow=F)    -> False  question_quota
今天过得怎么样？(allow=T)    -> True   ok
窗外的云像揉皱的纸(anchor=纸鹤) -> False no_anchor
下午那只纸鹤还在桌上         -> True   ok
爸，嗯×130                   -> False  too_long:132
```

负控三条全部符合要求；监控词表存在**过度拦截**（『你刚才在忙什么』这种无害问句也被拦），方向是安全的，不算缺陷。

### 1.2 问号配额（VERIFIED）

`_question_quota_left`（`standalone_webchat.py:880`）逐行只统计 `PROACTIVE_LOG` 中 `action=="sent"`、`at` 落在本地当日、`has_question` 为真的记录；发出时由 `:1581` 写入 `has_question = any(q in reply for q in _QMARKS)`。

自造当日日志验算（临时 `PROACTIVE_LOG`）：

```text
A 今日 sent+has_question=true 1 条、sent+false 1 条、rejected_content+true 1 条、昨日 true 1 条
  -> _question_quota_left = False   （只数今日 sent+true）
B 今日仅 sent+false、rejected_content+true、昨日 true
  -> True                            （没有已用配额）
C 今日两条 sent，第二条 has_question=true
  -> False
D 追加一行非法 JSON -> False         （坏行被跳过）
E PROACTIVE_LOG 不存在 -> True       （OSError 兜底放行）
```

现役补充：`data/logs/chat_proactive.jsonl` **当前不存在**（尚无任何 sent/rejected 记录），因此现役每一次都会走 OSError 兜底返回 True。该兜底是「每次调用都放行」而不是「只放一次」：若日志不可写，当日问号配额将一直不生效。今天没有 sent 记录，实际未造成超发；属于可用性兜底的边界，不是当前故障。

### 1.3 安全阀：**PARTIAL**

接线位置 `standalone_webchat.py:1555-1567`，计数器 `:809 _ANCHOR_REJECTS`（进程内、不落盘）：

```python
_ok, _why = _proactive_content_ok(reply, anchor=_anchor_now,
                                 allow_question=_question_quota_left(now))
if (not _ok) and str(_why) == "no_anchor":
    _ANCHOR_REJECTS["n"] += 1
    if _ANCHOR_REJECTS["n"] >= 3:
        _ok, _why = True, "anchor_relaxed"
        _ANCHOR_REJECTS["n"] = 0
elif _ok:
    _ANCHOR_REJECTS["n"] = 0
```

按同一状态机模拟三次：`[(1, False,'no_anchor'), (2, False,'no_anchor'), (3, True,'anchor_relaxed')]`——确认第 3 次放行并如实记录 `anchor_relaxed`。

另有 fail-open：`anchor` 取不到时（`_proactive_anchor()` 读库失败/空库返回 `""`），函数末尾 `if anchor and str(anchor).strip():` 整段跳过。实测 `anchor='' / '   ' / None` 时任意内容（『窗外的云像揉皱的纸』）都返回 `(True,'ok')`。

**判读（我的结论）：整道门不虚设，但『无锚点』这一条不是硬门。**

- 硬拒绝、长度、问号配额仍在，且生产还有「每日 1 条 + 最小 4h + 22:30–08:30 静默」三道外部约束，真实泄漏上限约 1 条/日。
- 但锚点是 research-c §3.3.4 明确列入「硬拒绝（不降级、不重试、不发）」的一项；当前实现连续 3 次必放行（重试间隔 30s，约 90s 内即可绕过），且锚点库不可读时整条校验静默失效。因此「没有具体锚点不发」无法作为可验收的硬保证，只能算尽力而为。
- 计数器是进程级而非按日/按消息，跨多次决策累计，也使放行点不可预测。

### 1.4 单测（VERIFIED）

```text
PYTHONIOENCODING=utf-8 py -3 -m unittest tests.test_proactive_content_gate
................
Ran 16 tests ... OK
```

---

## 2) F-11：sleep_started_at / sleep_mem_at 生产者

### 2.1 代码路径（VERIFIED）

`_auto_sleep`（`standalone_webchat.py:1168`）在翻转时：

- `:1191 st["sleep_started_at"] = float(now) if st["asleep"] else 0.0` —— 入睡写当前时刻，醒来清零；
- `:1195 _remember_life_event("sleep", "我睡着了"/"我醒了", window_sec=3600)` —— 入睡/醒来各记一条；
- `:1197-1203` 随后**重新读盘**再写 `:1201 _st2["sleep_mem_at"] = float(now)` —— 即「写记忆之后」才写该字段；该段失败只 `LOG.debug`，不回滚睡眠翻转。
- 全仓 grep：两字段的写入者只有 `standalone_webchat.py`（`mood_prompt_core.py:274/286` 只有默认值），不存在第二个写手。
- 调用点 `:1496`，位于主循环判决之前（`_life_state_tick` 之后、`_engine_proactive_decision` 之前），每轮 30s。

### 2.2 隔离实测（VERIFIED，临时数据目录 + 真 sqlite）

```text
A) before {asleep:false, energy:0.20, sleep_started_at:null, sleep_mem_at:null}
   _auto_sleep -> True
   after  {asleep:true,  energy:0.20, sleep_started_at:1797389792.57, sleep_mem_at:1797389792.57}
   memory rows: ['我睡着了']
B) before {asleep:true, energy:0.90, sleep_started_at:now-3600}
   _auto_sleep -> False
   after  {asleep:false, energy:0.90, sleep_started_at:0.0, sleep_mem_at:1797389792.57}
C) energy 0.60 / 醒着：_auto_sleep -> None，两字段保持原值（不写）
```

### 2.3 单测（VERIFIED）

```text
PYTHONIOENCODING=utf-8 py -3 -m unittest tests.test_selfcare_sleep
..........
Ran 10 tests ... OK
```

### 2.4 现役 `sleep_started_at` 仍为 0 的归因（VERIFIED）

时间线（全部来自文件/进程/记忆库，未改任何状态）：

```text
10:36:35  真实入睡：sleep_changed_at=1797388595.258929；memory doc id=20 text=我睡着了 created_at=10:36:35
10:37     上一轮（batch8）报告 §4.4 明确记录：sleep_started_at / sleep_mem_at 仍为 0，『这两个旧字段未被写入』
10:42:59  当前磁盘版 standalone_webchat.py 落盘（F-11 生产者在此版本中）
10:46:34  现役 8791 进程 PID 65340 启动（加载 10:42:59 版）
10:57–10:58 复查：asleep=true, energy=0.3374→0.3412, sleep_started_at=0, sleep_mem_at=0
```

结论：**本次睡眠发生在新代码之前**——入睡由旧进程（batch8 记录的 PID 87900，10:28:04 启动的旧代码）在 10:36:35 完成，当时没有生产者；现进程只是继承了 `asleep=true`，本轮没有发生睡眠翻转，所以两字段保持 0。实现所述归因成立。

需要补充的边界：醒来分支会把 `sleep_started_at` 置 0，因此**这次睡眠的起点不会被回填**；只有下一次真实入睡才会首次写入非 0 值。若要观测该字段生效，需等到下次入睡（或手工在隔离环境验，已做）。

---

## 3) F-12 判读

### 3.1 `decide` 的空记录与 asleep（VERIFIED）

`initiative_chat_policy.decide` 开头：`age=(record or {}).get(...)` 防 None；`if not record: return state_uncomputable`；随后才是 `(record.get("drives") or {}).get("asleep") -> asleep`。

```text
decide({}, now)                          -> {allow:false, reason:'state_uncomputable', intent:null}
decide({'drives':{'asleep':True}}, now)  -> {allow:false, reason:'asleep', intent:null}
```

两者已区分。现役侧证：`data/logs/initiative_decisions.jsonl` 末尾 5 条均为 `reason:"asleep"`（她确实在睡），没有把读不到状态混报成 asleep。

遗留文档漂移（不影响行为，建议同步）：`initiative_bridge.py:52-54` 的 docstring 和 `:62` 的告警仍写「空记录按 asleep 静默拒绝」，与 F-12 后的 `state_uncomputable` 相反。

### 3.2 注释、QUIET 常量与『多封一小时』审计说法（VERIFIED，附独立判读）

`QUIET_START=22.5`、`QUIET_END=8.5`，`_quiet()` 为 `hour>=22.5 or hour<8.5`，即静默窗 **[22:30, 08:30)**。边界实测：

```text
08:29 quiet_hours   08:30 allow(state_driven)   08:31 allow
22:29 allow          22:30 quiet_hours           22:31 quiet_hours
23:00 quiet          23:30 quiet                 23:59 quiet
22:35/22:50/23:05/23:20/23:29 -> 全部 quiet_hours
```

- 注释「静默 22:30–08:30：末条 ≤22:30、首条 ≥08:30」与代码一致：08:30 整可发（≥08:30 成立）；22:30:00 整即封，最后可发 22:29:59，因此「末条 ≤22:30」按「不晚于 22:30」读成立。若把它读成「22:30 整仍可发」则差 1 秒，属措辞精度，不是行为缺陷。
- 审计说法（`docs/audit-f-algorithm-intent-2026-12-15.md:207`）「现码多封 22:30–23:30 这一小时」：**字面成立**——相对 research-c 表中写的静默窗 23:30–08:00，代码把起点提前到 22:30（多封 1 小时），终点也延到 08:30（多封 0.5 小时）。
- 但**不是缺陷**：research-c 同一处还要求「首条 ≥08:30、末条 ≤22:30」，22.5–8.5 正是该约束的实现；`docs/plan-g-2026-12-15.md:792` 的裁决与我的实测一致。
- 若把「多封」理解成「多放行/多发送一小时」，则**不成立**：22:30–23:30 实测全部 `quiet_hours`，没有任何多发送窗口。

### 3.3 单测（VERIFIED）

```text
PYTHONIOENCODING=utf-8 py -3 -m unittest tests.test_initiative_policy
......
Ran 6 tests ... OK
```

---

## 4) 回归

### 4.1 Python 全量（VERIFIED）

仓库根逐个跑 28 个 `tests.test_*` 模块（每模块独立进程、`PYTHONIOENCODING=utf-8`）：

```text
28/28 退出码 0；合计 Ran 204 tests，0 失败。
各模块条数：5,4,10,13,5,6,2,6,4,27,2,3,8,3,5,16,11,4,3,2,7,1,10,10,11,6,2,18
（含 test_emotion_single_source 10；test_security_paths 为 1 条，单数输出）
```

### 4.2 插件构建与测试（VERIFIED）

```text
cd dsh-plugin/lysmor-companion && node build.mjs   -> build ok（built lib/）
node --test tests/ -> # tests 74 / # pass 74 / # fail 0 / # skipped 0；NODE_EXIT=0；duration_ms 26749
```

### 4.3 端口、配置哈希（VERIFIED）

```text
8002 200 / 8003 200 / 8005 200 / 8006 200 / 8007 200 / 8009 200 / 8010 404 / 9455 200 / 8791 200
51049 401（GUI 正常响应）
8791 /api/system-alert 200 {"active": false, "at": 0, "status": "ok", "text": ""}
8005 /api/system-alert 404（该路由属 8791，符合既有口径）
llm_config.json md5 前=后=08e7a751fa667b668af56ad14c76d82d
```

（8001/8004 当前不在监听，与 batch8 基线一致，属既有部署形态：chat 由 8791 承担。）

### 4.4 现役 `/api/field-audit`（**FAILED**）

```text
curl -sS -i -m 20 http://127.0.0.1:8791/api/field-audit
curl: (52) Empty reply from server
http_code=000 time_total=0.0028s
```

定位：`standalone_webchat.py:2090` 路由直接调用 `_field_audit_update()`，但**全仓没有任何定义**：

```text
grep -rn "_field_audit_update" runtime  -> 只命中 :2090 调用点
import standalone_webchat as w; hasattr(w, '_field_audit_update') -> False
w._field_audit_update() -> AttributeError: module 'standalone_webchat' has no attribute '_field_audit_update'
git diff --cached -> 该调用行是本次新增（+  return self._json(200, _field_audit_update())）
```

`NameError` 未被 `do_GET` 捕获 → 连接被直接关闭，所以是 000/52，而不是 500。旁证：`data/lifekernel/state/field_baseline.json` 存在（mtime 10:30，`__created_at` 10:31:04、`__updated_at` 10:33:43），说明 10:30 那版运行代码里曾有实现；当前树只剩路由、实现丢失。**重启不能修复**，必须补函数或摘掉该路由。

这是本轮最典型的「看似修了其实没接线」：有路由、有基线文件、有文档（`plan-g:631`），但当前树点下去就是断连。

### 4.5 现役状态与预计醒来（VERIFIED）

```text
GET 8791 /api/health          200 {"ok": true, "mode": "standalone", "port": 8791}
GET 8791 /api/proactive-status 200 {"ok": true, "live": true, "last_tick_at": 1797389808.6,
                                    "last_at": null, "threshold_secs": 90.0, "proactive_disabled": false}
life_state: asleep=true, energy=0.3412227266526884, loneliness=0.224,
            sleep_started_at=0, sleep_mem_at=0,
            sleep_changed_at=1797388595.258929 (10:36:35), last_update=10:58:18
```

**预计醒来时间算法**（代码常量 + 实测速率双证）：

```text
醒来条件：_auto_sleep 中 asleep and energy >= 0.85   （每轮 30s 检查一次）
睡眠恢复：life_tick.SLEEP_RECOVER_PER_HOUR = +0.115 / 小时（积分上限 MAX_DT=72h，此处不触发）
ETA = last_update + (0.85 - energy) / 0.115 * 3600
    = 10:58:18 + (0.85-0.34122)/0.115 h
    = 10:58:18 + 4.4242 h
    = 2026-12-16 15:23:45 CST（±30s 循环 tick）
注：睡眠中 energy 正以 0.115/h 上升，剩余时间不变量，故 ETA 在本次睡眠内稳定在 15:23:45。
旁证：10:46 energy≈0.318 → 10:54 energy≈0.3336，约 0.112/h，与 0.115 常数一致。
```

说明：醒来时同一条分支会把 `sleep_started_at` 清 0，因此该字段不会因为这次睡眠结束而变成非 0；要等下一次入睡。

---

## 5) 关键问题

1. **FAILED / 最关键**：`/api/field-audit` 路由调用不存在的 `_field_audit_update`，现役直接断连（000/52），且当前磁盘版本同样没有实现——补测试/重启都无效，需要补函数或移除路由。
2. **PARTIAL / 门**：内容闸门的硬拒绝、长度、问号配额都真实生效（16 条测试全 OK）；但「无锚点」不是硬门：连续 3 次必放行 `anchor_relaxed`，且 `anchor` 为空（记忆库读不到/空库）时整条锚点校验被静默跳过。结论：**整门不虚设，锚点这一条形同建议**，与 research-c §3.3.4「硬拒绝（不重试）」有偏差。
3. **F-11 不是没接线**：生产者确实存在并在隔离环境真实写入；现役两字段仍为 0 的原因是本次睡眠（10:36:35）发生在生产者落盘（10:42:59）与现进程启动（10:46:34）之前，且醒来只会清 0——不会回填。归因成立，但「现役字段仍为 0」在下次入睡前不能当作已生效的证据。
4. **F-12 行为已修，文档未同修**：`initiative_bridge.py:52-54/62` 仍写「空记录按 asleep」，与 `state_uncomputable` 相反；另 `initiative_chat_policy` 注释的 22:30 边界按「≤22:30」理解成立，精确说应是「<22:30 才可发」。
5. **验证期间树在动**：10:52:26 又有一次编辑（行号位移），现役进程加载的是 10:42:59 版；本轮所有结论按 hash `a281018c…` 复跑，F-13/F-11/F-12 函数体在两次读取间逐字一致。

## 6) 产物

```text
.tmp-verify-batch9/f13_probe.py / f13_probe.json    # 27 条闸门样本、配额、安全阀、dnd
.tmp-verify-batch9/f11_probe.py / f11_probe.json    # 隔离入睡/醒来/无翻转 + live_state 只读快照
.tmp-verify-batch9/f12_probe.py / f12_probe.json    # 空记录/asleep/11 个时间边界/22:30–23:30 窗口
.tmp-verify-batch9/field_audit_probe.py / .json     # has_attr=False + AttributeError
.tmp-verify-batch9/pytests2.log / module_summary2.txt  # 28 模块 204 条回归
.tmp-verify-batch9/node-tests.out                   # 74/74
.tmp-verify-batch9/hash_before.txt / hash_after.txt # 前后 hash 一致
```