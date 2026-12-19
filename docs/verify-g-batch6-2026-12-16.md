# Batch 6 独立复验报告（2026-12-16 09:22–10:50 批次）
> **文档状态：historical（历史证据，非当前规范）** · 当前有效设计见 [DESIGN-INDEX.md](DESIGN-INDEX.md)

- 复验者：verify-batch6（独立蓝军，只取证不定级）
- 复验时刻：2026-12-16 09:45–10:20（Asia/Shanghai）
- 仓库：`D:\DSH-PLUGIN\Lysmor`
- 纪律：未执行 `git reset/checkout/clean`；未 kill 8791(44648) / 51049(73184)；未改 `runtime/fish_runtime/llm_config.json`（md5 前后一致）。所有实测都在临时数据目录 + 独立端口（8971/8972）内进行，临时脚本目录 `.verify6/` 已在收尾删除。
- 结论汇总：**VERIFIED 20 / PARTIAL 1 / FAILED 0**（21 项）

| # | 检查项 | 结论 |
|---|---|---|
| A1 | LAST_USER 初值 / START_AT / 90s grace / 恢复调用 / 用 USER_CONTACT | VERIFIED |
| A2 | 隔离实测：12h→allow=true(state_driven)、5min→allow=false(user_just_spoke) | VERIFIED |
| A3 | `tests.test_proactive_contact` 5 条 OK | VERIFIED |
| B4 | `_auto_sleep` 0.30/0.85、自护记忆映射、失败写 `_plog action=error` | VERIFIED |
| B5 | `SELF_CARE['rest']`=+0.08、`REST_ENERGY_THRESHOLD=0.0` + 停用注释 | VERIFIED |
| B6 | 隔离实测 energy=0.29 → asleep=true + 1 条 source=sleep 记忆（带 create_time） | VERIFIED |
| B7 | `tests.test_selfcare_sleep` 8 条 OK | VERIFIED |
| C8 | `derive_pad` clamp（P −1..1 / A,D 0..1）+ 极端负状态 dominance 不为负 | VERIFIED |
| D9 | `/api/behavior` 结构 + `?limit=0` 夹到 1 | VERIFIED |
| D10 | 决策行 `_blog` 带 `action=decide` | VERIFIED |
| E11 | lifeviz `pick_expression` 无 return 后死代码 + 隔离调用行为 | VERIFIED |
| F12 | hub 删 `/api/brain-*`、`/lvb/{name}`、`lvb_static`；保留 `/api/runtime/{action}` | VERIFIED |
| F13 | video 删 `/api/screen/watch`、`SCREEN_WATCH_ENABLED=False`；保留 pico 两接口 | VERIFIED |
| F14 | 现役 8009/lvb/pulse.js=404、8005/pulse.js=200、`code/hub/static/lvb` 不存在 | VERIFIED |
| F15 | 「Pico 消费者是头显 APK（不在本仓）」的依据强度 | **PARTIAL** |
| G16 | D-23 测试资产：真调 `evaluate()`；llm provider 改成「无 allow_external 不可用」 | VERIFIED |
| G17 | 变异负控：去掉 allow_external 判定 → 3 条红；还原 → 绿 | VERIFIED |
| H18 | 插件 `node build.mjs` + `node --test tests/` 74/74；`src/index.js`≡`lib/index.js` | VERIFIED |
| H19 | inject 含 attachments/credentials；`/persona` 已删；投递优先 agents 服务并可回落 | VERIFIED |
| H20 | studio-views / e13-push 断言承重、已登记；drift 变异负控红→绿 | VERIFIED |
| I21 | 全量回归：20 个 Python 模块 139 条 OK、插件 74/74、9 端口、system-alert、md5 | VERIFIED |

---

## A. 主动性接触时刻（本轮最关键修复）

### A1 — VERIFIED

命令：`grep -n 'LAST_USER\|START_AT\|startup_grace\|_restore_user_contact\|USER_CONTACT' runtime/fish_runtime/lifekernel/standalone_webchat.py`

```
70:START_AT = time.time()  # 进程启动时刻；只用于「刚启动 90 秒内先别主动」这一条诚实理由
71:LAST_USER = {"at": 0.0}
79:USER_CONTACT = {"at": 0.0}
82:def _restore_user_contact(path=None):
1219:    _restore_user_contact()  # 先恢复真实接触时刻，再决定要不要主动
1243:            rec, pol = _engine_proactive_decision(now)
```

- LAST_USER 初值 = `0.0`，不是 `time.time()`；`START_AT` 单独存在。✓
- 90s 宽限在 `_engine_proactive_decision` 内，理由如实写 `startup_grace`：

```
687:def _engine_proactive_decision(now):
688:    if float(now) - START_AT < 90.0:
691:        return {"chosen_intent": {}}, {"allow": False, "reason": "startup_grace", "intent": None}
692:    rec, pol = engine_decision(
697:        # 不再用 LAST_USER（它曾经等于进程启动时刻，导致每次重启都判 user_just_spoke）。
698:        last_user_at=float(USER_CONTACT.get("at") or 0),
```

- 决策只用 `USER_CONTACT`，注释明确「不再用 LAST_USER」。✓
- `_restore_user_contact` 在 `_proactive_loop` 开头调用（1219），而 `main()` 于 2122 启动该线程 → **属于启动路径**。
- 写入侧：DSH 说话（518-522）与网页 `/api/send`（1952-1954）都同时更新 `LAST_USER` 与 `USER_CONTACT`，并落盘。

> 观察（不影响本项判定）：现在 `LAST_USER` 只写不读（全仓 grep 只剩赋值与注释），71/76-77 行注释仍写着「LAST_USER 起点是进程启动时间…用于启动宽限」——这是过期注释，属文档漂移，非功能缺陷。

### A2 — VERIFIED（隔离实测）

环境：`LYSMOR_DATA_DIR=<tempdir>`、`FISH_STANDALONE_PORT=8971/8972`（不碰 8791/8899）、复制真实 `life_state.json` 作种子（只读源文件）。因 `START_AT` 是模块导入时刻，实测分两段：直接判（grace 内）与 `START_AT=now-200`（模拟已过 90s）。

```
LOCAL_NOW_H 09:47
A2_GRACE {"allow": false, "reason": "startup_grace", "intent": null}
A2_RESTORED_DELTA_H 12.0
A2_12H {"allow": true, "reason": "state_driven", "intent": "seek_connection"} chosen= seek_connection sd= 0.7709 would_act= eligible
A2_5MIN {"allow": false, "reason": "user_just_spoke", "intent": null}
A2_5MIN_CHOSEN seek_connection
```

要点：12h 场景的接触时刻来自 `life_state.last_user_at`（`_restore_user_contact` 读回 12.0h），不是进程启动时刻——这正是修复点。
另一个中间发现（诚实记录）：首轮探针把 thirst/hunger 设成 0.9，得到 `allow=false reason=not_chat_intent intent=seek_water`——生理意图本来就不许变成打扰，属策略正确行为；把驱动改回社交维度（loneliness/clinginess 高、thirst/hunger 低）后即得 `state_driven`。

### A3 — VERIFIED

命令：`py -3 -m unittest tests.test_proactive_contact -v`

```
test_long_silence_allows_proactive ... ok
test_recent_message_blocks_for_30_minutes ... ok
test_last_user_starts_at_zero_not_process_start ... ok
test_restore_is_safe_when_state_missing ... ok
test_restore_reads_persisted_contact_time ... ok
Ran 5 tests in 0.065s
OK
```

锁 bug 的是：
- `test_last_user_starts_at_zero_not_process_start`：直接锁「初值不能是进程启动时刻」这条根因。
- `test_restore_reads_persisted_contact_time` / `test_restore_is_safe_when_state_missing`：锁恢复路径（有值恢复、缺失不炸）。
- 两条 policy 用例（`test_long_silence_allows_proactive` / `test_recent_message_blocks_for_30_minutes`）锁策略语义 `state_driven` vs `user_just_spoke`，是 bug 的**表象**契约。

## B. 睡眠真能发生 + 生活事件记忆

### B4 — VERIFIED

```
997: flip = (not asleep and energy <= 0.30) or (asleep and energy >= 0.85)
1023: _remember_life_event("sleep", "我睡着了" if st["asleep"] else "我醒了",
887: _care_mem = {"eat": "food", "drink": "water", "rest": "rest"}.get(kind)
1288: _plog({"at": "%.0f" % now, "action": "error", "intent": kind,
```

- 入睡阈值 0.30、醒来 0.85 ✓（≤0.30，注释解释「0.15 永远到不了」的旧 bug）。
- 自护记忆映射 `{eat:food, drink:water, rest:rest}` ✓（注释点明旧实现 `food if eat else water` 会把「歇一会儿」记成喝水，还压掉随后真实喝水）。
- 主动消息生成失败写 `_plog action=error`（含 intent/expression/behavior/error 截断 200 字）✓。

> 观察：929 行段顶部注释还写着旧阈值 0.15，与 997 行的 0.30 不一致——注释漂移，建议顺手改掉。

### B5 — VERIFIED

```
life_tick.py:67 SELF_CARE = {
     "eat": {"hunger": -0.55},
     "drink": {"thirst": -0.70},
     "rest": {"energy": +0.08},
 }
initiative_engine.py:74 REST_ENERGY_THRESHOLD = 0.0
initiative_engine.py:71-74  自动「歇一会儿」已停用（置 0 = 永不触发）…rest 与入睡同一阈值(0.30)，
                            _auto_sleep 先跑 → 睡眠总是先赢；调高会让精力被抬回 0.42，永远不睡（48h 实测 0 次入睡）
```
- `SELF_CARE['rest'].energy = +0.08 ≤ 0.10` ✓
- `REST_ENERGY_THRESHOLD = 0.0` 且带「已停用 + 为什么」注释 ✓

### B6 — VERIFIED（隔离实测）

临时数据目录内：`life_state.energy=0.29`、`asleep=false`，调用 `_auto_sleep(now)` 后回读状态与记忆库。

```
B6_AUTO_SLEEP_RET True ASLEEP_AFTER True ENERGY_AFTER 0.2895977761030197
B6_DOCS_COUNT 1
B6_DOC sleep-1797385616-135 source= sleep create_time= 1797385616.1358986 created_at= 2026-12-16 09:46:56
```
- `asleep` 由 False → True ✓；能量按积分微降（0.2896）而非被「歇一会儿」抬高 ✓。
- 记忆库恰好多出 1 条 `source=sleep`，`metadata.create_time` 与 `created_at` 都在 ✓。

### B7 — VERIFIED

命令：`py -3 -m unittest tests.test_selfcare_sleep -v` → `Ran 8 tests ... OK`（PadDimension 3 条、SelfCareMemory 2 条、SleepReachable 3 条）。

## C. PAD 量纲

### C8 — VERIFIED

```
266:def derive_pad(state):
273:    arousal = _clamp(0.55 * e + 0.30 * adr + 0.15 * cor, 0.0, 1.0)  # F-06：A∈[0,1]
277:    dominance = _clamp(0.5 + 0.40 * v + 0.20 * (e - 0.5) - 0.30 * cor, 0.0, 1.0)
```

极端负状态实测（valence=-1 / energy=0 / cortisol=1 / adrenaline=0）：

```
C_EXTREME_NEG_PAD {"pleasure": -1.0, "arousal": 0.15, "dominance": 0.0}
C_DOMINANCE_NEG False
```
- pleasure 取有符号 −1..1 ✓；arousal/dominance 都是 0..1 ✓；dominance 不为负 ✓（旧 bug 曾是 −0.3）。

## D. /api/behavior 与决策行

### D9 — VERIFIED

```
GET /api/behavior?limit=3
{"ok": true, "count": 46, "items": [ …3 条… ], "summary": "最近一次：动作=startup 选中=- 最高概率=-"}

GET /api/behavior?limit=0
{"ok": true, "count": 46, "items": [ …1 条… ]}
```
代码侧夹取：`1819: limit = max(1, min(200, limit))` ✓（结构 ok/count/items/summary 齐全）。

### D10 — VERIFIED

```
1265:                _blog({"at": "%.0f" % now, "action": "decide", "mode": behavior_mode,
                       "selected": arb.get("selected"), …})
```
`/api/behavior` 的 `?action=` 是逐行比对 `obj.get("action")`，字段名一致 → `?action=decide` 可匹配。✓

> 观察：`decide` 行只在「策略允许 + arbiter 模式」这条分支里写；现役日志 46 条全是 `startup`，`?action=decide` 目前 `count=0`（还没出现过允许的主动轮）。allow=false 的可审计性由另一条链路承担，实测 `data/logs/initiative_decisions.jsonl` 尾部有真实记录：
> ```
> {"at":1797385327.8,"chosen":"","allow":false,"reason":"below_action_threshold","urgency":null,"reasons":[]}
> ```
> 即「为什么没发」有据可查；只是「允许后选了谁」要等第一次真实主动才出现。

## E. lifeviz 表情死代码

### E11 — VERIFIED

`code/lifeviz/server.py:144-203`：taste 高光已上移到最终 `return ""` 之前，之后不再有语句（`_axes` 是新函数），无 return 后死代码 ✓（注释还记录了「这段以前写在 return 之后」）。

隔离调用（`importlib` 直接加载 server.py，不监听端口）：

```
E_NO_TASTE   ('', '平静')
E_TASTE_NOW  ('exp04_blush', '刚尝到好吃的')
E_TASTE_OLD  ('', '平静')
E_TASTE_GLOW 8.0
```
`last_taste_at=now-2` → `exp04_blush`；不带/过窗（1h 前）→ 空 ✓。

## F. D-19（python-finish 交付）

### F12 — VERIFIED

```
hub/server.py:696  # 2026-12-16 D-19 连带：/lvb/{name} 与 static/lvb/ 已删除。
hub/server.py:773  # 2026-12-16 D-19：/api/brain-stats|recent|graph|node 已删除（与 /api/stats|recent|graph|node
                   # 重复代理，脑内页面 code/hub/static/brain/app.js 用的是后者；全仓 0 调用方）
hub/server.py:765  app.router.add_post("/api/runtime/{action}", runtime_control)
```
`build_app()` 路由表内已无 `/lvb/…`、无 `/api/brain-*`；`grep -n 'lvb' code/hub/server.py` 只剩注释（无 `lvb_static` 函数）。`/api/runtime/{action}` 保留且有真实消费者（本文件 runtime 页内联 `fetch('/api/runtime/'+action)`）。✓

### F13 — VERIFIED

```
video/server.py:2286  SCREEN_WATCH_ENABLED = False
video/server.py:2759  async def _screen_watch(on: bool):   # 内部 helper，非路由；首行 if not SCREEN_WATCH_ENABLED → skip
video/server.py:4143  # 2026-12-16 D-19：/api/screen/watch 已删除（仅转发 8014，已退役服务…）
video/server.py:4152  app.router.add_get("/api/pico_probe", api_pico_probe)
video/server.py:4153  app.router.add_post("/api/pico_look", api_pico_look)
```
- 路由 `/api/screen/watch` 已不在 `add_*` 里（`grep 'add_.*screen/watch'` 0 命中），现役 8003 也确认 404。
- `SCREEN_WATCH_ENABLED=False` ✓（`_screen_watch` 保留为陪玩内部调用，被开关短路，属可回滚残留而非死路由）。
- `/api/pico_look`（POST）、`/api/pico_probe`（GET）保留 ✓，且 `/api/screen/state` 仍在（不在删除清单内）。

### F14 — VERIFIED

```
8009 /lvb/pulse.js        -> 404
8005 /pulse.js            -> 200
ls code/hub/static/lvb    -> No such file or directory
```

### F15 — PARTIAL

证据（都查了）：

```
code/tools/pico_deploy.ps1:15  & $adb install -r "D:\dev\companion-window.apk"
code/tools/pico_deploy.ps1:21  & $adb shell pm grant com.companion.window android.permission.CAMERA
code/tools/pico_deploy.ps1:26  & $adb shell am start -n com.companion.window/com.unity3d.player.UnityPlayerActivity
code/tools/pico_check.md:9     1. adb 是否连上头显
code/tools/pico_check.md:12    4. 头显里有没有 CameraVision / voice 日志
code/video/panel_stream.py:2   把TA的视频页（panel 模式）截成 MJPEG，给 Pico 浮窗用。
code/video/server.py:3965      # 对外约定接口：Pico 眼镜端 com.companion.window 上传第一视角帧（UI 侧 camera_source=pico 开关依赖它）
find . -name '*.apk'  ->  (空)
```

支持的部分：
- 「APK 不在本仓」**确证**（仓内 0 个 .apk；部署脚本装的是仓外绝对路径 `D:\dev\companion-window.apk`）。
- 「头显端确实有一个外部安卓 App、且专为这套服务部署」**有据**（安装/授权/强停/启动/拉 DebugCapture 全流程 + pico_check 要查头显里的 CameraVision 日志）。
- 「UI 的 camera_source=pico 依赖它」**有据**：`api_pico_look` 首行 `if camera_source() != "pico"` 直接短路，`video/static/app.js:1408` 读 `/api/camera_source`。

不足的部分（为什么不是 VERIFIED）：
- 仓内**没有任何制品**能证明那个 APK 真的会 `POST /api/pico_look` 或轮询 `/api/pico_probe`（无 APK 源码、无协议文档、无抓包/日志样本）。
- `panel_stream.py` 的「给 Pico 浮窗用」只能证明**服务端为它准备画面**（8014 MJPEG），不能证明调用关系方向。
- 真机不可用（无头显/无 adb 设备），本轮无法端到端验证；impl 文档自己也写了「只能证明它不是桩」。

结论：**保留这两个接口是对的**（删一个可能存在的外部客户端的接口，风险大于收益），但「消费者就是它」目前是**有依据的推断**，不是已证事实。建议：下次头显在线时用 `pico_deploy.ps1` + `adb logcat` 抓一次 `/api/pico_look` 命中日志（或给 `PICO_STAT["frames"]` 加一条可观测日志），把推断升级为事实。

## G. D-23 测试资产

### G16 — VERIFIED

```
tests/test_initiative_bridge.py:47-70
    def test_engine_produced_record_is_gated_the_same_way(self):
        """D-23：夹具必须跟真实引擎产出同构。上面的 record() 是手写 dict……"""
        import initiative_engine as ie
        rec = ie.evaluate({"state": {...}, "messages": [], "traits": {}, "relationship": {}},
                          now=1000.0, quiet_start=0.0, quiet_end=0.0)
        self.assertEqual([x["intent_kind"] for x in rec["intents"]], ["seek_food"])
        actions = bridge.allowed_actions(rec)
```
→ 真调 `evaluate()` 并把引擎产出喂给 `allowed_actions`，不是手写 dict ✓。

`tests/test_standalone_llm_provider.py:40-60` 已改名/重写为 `test_external_https_requires_consent_before_usable`，断言 `_usable(cfg)` 在无 `allow_external` 时为 False、置 True 后才 True；另加 `test_truthy_non_bool_is_not_consent`（`"yes"/1/"true"/[1]` 都不算同意）✓。

### G17 — VERIFIED（变异负控，隔离副本）

把 `standalone_llm.py` + `tests/test_standalone_llm_provider.py` 拷到 `.verify6/mutg/`（live 树不动），基线 → 变异（删掉 `and src.get("allow_external") is True`）→ 还原：

```
--- baseline ---   Ran 10 tests ... OK
MUTATED_OK
--- mutated ---
FAIL: test_external_https_without_consent_is_rejected
FAIL: test_truthy_non_bool_is_not_consent
FAIL: test_external_https_requires_consent_before_usable
Ran 10 tests ... FAILED (failures=3)
--- restored ---   Ran 10 tests ... OK
```
live 的 `runtime/fish_runtime/lifekernel/standalone_llm.py:60` 仍是 `if base.startswith("https://") and src.get("allow_external") is True:`（未被我的负控污染）。

## H. 插件侧（plugin-finish 交付）

### H18 — VERIFIED

```
$ node build.mjs        → built lib/
$ cmp src/index.js lib/index.js → CMP_SAME（无输出差异）
$ node --test tests/    → # tests 74 / # pass 74 / # fail 0 / duration_ms 26239
```
基线 65 未退化，本次 74（+9）。

### H19 — VERIFIED

```
src/index.js:41  export const inject = ['tools', 'connection', 'systemPrompt', 'commands', 'llm', 'attachments', 'credentials']
src/index.js:1589 // E-12：/__lysmor-companion/persona 已删除。（注释；路由表内已无该路径）
src/index.js:1905-1917 const resolveAgent = (sid) => {
        const cached = liveAgents.get(sid) …
        const svc = typeof ctx.get === 'function' ? ctx.get('agents') : null
        …const a = svc.get(sid)…  catch { /* 回落事件注册表 */ }
src/index.js:1921  const deliverToSessions = (item, storeOverride) => {
```
- inject 含 attachments + credentials ✓（注释说明不加会 `cannot get property … without inject` 静默回落 env）。
- `/persona` 路由已删（`grep -rn '__lysmor-companion/persona' src lib tests` 只命中注释与一条**断言其不存在**的测试）✓。
- 投递：`resolveAgent` 先查 `agent/created` 收集的句柄缓存，未命中再 `ctx.get('agents').get(sid)` 补回并缓存，取不到才判 `no_live_agent`（并 warn 留痕）；热重载场景有专门用例覆盖：`tests/runtime-apply.test.mjs:305` `E-05：热重载后 liveAgents 无句柄时，回落 ctx.get("agents").get(sessionId) 仍能投递` → `assert.equal(r.delivered, 1)` ✓。

> 观察：注释写「优先 ctx.get('agents')」，代码实际是「缓存优先、miss 才查 agents 服务」。功能上两者都覆盖（缓存命中说明句柄本来就是真的），只算注释与实现顺序的措辞差，不影响投递正确性。

### H20 — VERIFIED

- `tests/studio-views.test.mjs`（3 条）：真加载 `src/index.js` → 真 `apply` → 真调 `/studio?view=…`；断言一致时 `drift=false`、中途切理智后 `hash≠taken.hash` 且 `drift=true`；`node` 缺 id 报 `id required`、未知 view 报 `unknown view: …`（不静默成功）、`/persona` 别名不存在、`/studio` 必须在。
- `tests/e13-push.test.mjs`（2 条）：`since=0/缺省` 只初始化到 `last=2` 且**不回放** items；`since=5` 只取增量并校验请求 URL 带 `since=5`；首轮轮询只读 `r.last` 落盘游标、`cache.push` 为空、`/panel` 暴露 `pushCursor=2`。
- `tests/index.js` 两个文件都已 `import`（E-18 / E-13 注释在列）✓。

变异负控（隔离副本 `.verify6/mutplug/`，live 树不动）：把 `drift: Boolean(taken && taken.hash !== hash)` 改成 `drift: false`：

```
--- baseline ---  # tests 3 / # pass 3 / # fail 0
MUTATED_OK
--- mutated ---   not ok 1 - E-18/E-02：view=persona …（中途切理智后前缀与现算不一致，drift 必须为 true）
                  # tests 3 / # pass 2 / # fail 1
--- restored ---  # tests 3 / # pass 3 / # fail 0
```

## I. 回归

### I21 — VERIFIED

1) Python 全量（仓库根，逐模块 `py -3 -m unittest tests.test_*`，20 个模块 **139 条全 OK**）：

```
test_chat_context 4 · test_gate 13 · test_http_retry 5 · test_initiative_bridge 6
test_initiative_engine_state 2 · test_initiative_policy 4 · test_kernel_event_queue 4
test_life_tick_closure 25 · test_memory_recall 3 · test_outcome_tracker 6
test_proactive_contact 5 · test_proactive_state 4 · test_release_scripts 2
test_security_paths 1 · test_selfcare_sleep 8 · test_standalone_llm_provider 10
test_standalone_prompt 11 · test_static_safety 6 · test_video_paths 2 · test_video_text_utils 18
→ 20/20 OK，0 failed
```

2) 插件：`node --test tests/` → 74/74（见 H18）。

3) 9 端口全 LISTENING（与 batch3 同一份清单，8010 根 404 属预期）：

```
8002 85140 · 8003 25256 · 8005 70372 · 8006 84736 · 8007 52176
8009 43128 · 8010 64884 · 9455 68648 · 8791 44648
根路径状态码：8002/8003/8005/8006/8007/8009 200 · 8010 404 · 9455 200 · 8791 200
（另：51049 DSH GUI 401，不属九服务；8099 是无关的 yonbip 页面，不在本仓范围）
```

4) `/api/system-alert` → `{"active": false, "at": 0, "status": "ok", "text": ""}` ✅

5) `llm_config.json` md5 **前后一致**：

```
复验开始：08e7a751fa667b668af56ad14c76d82d  runtime/fish_runtime/llm_config.json
复验结束：08e7a751fa667b668af56ad14c76d82d  runtime/fish_runtime/llm_config.json
```

6) 现役进程确实跑的是本批新码（不是只在磁盘上改了）：

```
文件 mtime：standalone_webchat.py 09:33:52 · life_tick.py 09:31:33 · hub/server.py 09:40:28
            video/server.py 09:34:21 · lifeviz/server.py 09:37:57
进程启动：8005 09:40:31 · 8006 09:40:32 · 8007 09:40:33 · 8009 09:40:34 · 8010 09:40:35
          9455 09:40:36 · 8791 09:40:37
```
全部启动时刻晚于对应文件最后一次修改 → 新码已生效；旁证：现役 8009 对 `/api/brain-stats` 与 `/lvb/pulse.js` 都是 404，8003 对 `/api/screen/watch` 404、对 `/api/pico_probe` 200、对 `/api/pico_look`(GET) 405。

---

## 结论与风险

1. **计数：VERIFIED 20 / PARTIAL 1 / FAILED 0。** 唯一 PARTIAL 是 F15（Pico 消费者身份只有推断级证据，接口保留本身仍是对的）。
2. **最关键修复（A）已闭环**：`LAST_USER` 不再是启动时刻、决策只认 `USER_CONTACT`、启动先恢复 `life_state.last_user_at`、90s 宽限理由如实。隔离实测两条关键分支（12h→`allow=true/state_driven`、5min→`allow=false/user_just_spoke`）都成立，并有 5 条回归锁住。
3. **睡眠闭环已成立**：0.30/0.85 + `rest` 降到 +0.08、自动 rest 停用（`REST_ENERGY_THRESHOLD=0.0` 并写明原因），实测 energy=0.29 真的睡着且落 1 条 `source=sleep` 记忆——这是「会累会睡」从口号变成可观测事实的关键一步。
4. **没有发现「看起来修了其实没接线」的致命项**。三处擦边已逐条查到底：
   - `_restore_user_contact` 不在 `main()` 里，而在 `_proactive_loop` 首行，且该线程由 `main()` 启动 → 属启动路径，**是接线的**（若哪天 `FISH_DISABLE_PROACTIVE=1` 则整条主动链路关停，恢复自然也不需要）。
   - `_blog action=decide` 只在「允许 + arbiter」分支写，所以现役 `?action=decide` 目前 `count=0`；这不是没接线，而是还没出现被允许的主动轮。allow=false 的审计由 `initiative_decisions.jsonl`（实测有真实记录）承担。
   - `LAST_USER` 现在是**只写不读**的死状态，配 71/76-77 行过期注释；`_auto_sleep` 上方注释（929 行）仍写旧阈值 0.15。两处都是文档漂移，建议清理，但不影响行为。
5. **F15 的补证建议**（唯一 PARTIAL）：把 `PICO_STAT["frames"]` 或 `/api/pico_look` 命中写进可观测日志，下次头显上线时抓一次命中，即可把「推断」升级为「事实」；在那之前不建议为了「仓内 0 调用方」而删这两个接口。
6. 纪律确认：未做任何 reset/checkout/clean；未 kill 8791/51049；未改 `llm_config.json`；live 树的本次改动与我的临时副本完全隔离（`.verify6/` 已删除，仓库只剩本报告一个新文件）。
