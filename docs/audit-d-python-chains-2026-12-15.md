# Lysmor Python 侧中断链路与未接线审计（D 组 · 2026-12-15 复核）
> **文档状态：historical（历史证据，非当前规范）** · 当前有效设计见 [DESIGN-INDEX.md](DESIGN-INDEX.md)

> 一句话结论：上一轮 23 条里 **6 条确认修好**（A#1/A#2/A#3/A#11/A#12/A#23）、**2 条部分修好**（A#7 只统一了路径、消费者仍缺；A#22 主路径已收敛、回落路径仍在）、**15 条仍在**。**主动说话这条链不是「修好了」，而是被换到了一个新的死点**——`life_state` 现在会写、`state_stale` 也不再生效，可引擎选的意图永远是 `seek_water/seek_food/rest`，策略在最后一道门 `not_chat_intent` 把它拒掉。加上饥饿/口渴只增不减、情绪反馈事件无消费者，她的「主动性」在数据上等于永久静音。

**审计时刻**：2026-12-15 22:30–22:50（Asia/Shanghai）。**仓库根**：`D:/DSH-PLUGIN/Lysmor`。
**范围**：`code/`（9 服务）、`runtime/fish_runtime/`（活代码，忽略 `fish_runtime.bak-*`）、`runtime/dsh_llm.py`、`runtime/fish_migrate.py`、`configure.py`、`tests/`、`data/` 资产。**不审 `dsh-plugin/`**（仅在判定「有无消费者」时把它当旁证读了几处字符串，不评价其实现）。
**只读声明**：本报告是唯一写入物。所有结论均给出实际执行的命令或 `file:line`；拿不准的进 §9「未验证」。

## 0. 一页数字

| 指标 | 值 | 取证方式 |
|---|---|---|
| 本轮条目 | **27 条**（P0 3 / P1 13 / P2 11） | 见 §2–§4 |
| 上轮 23 条现状 | 已修 6 / 部分 2（A#7、A#22）/ 仍在 15 | §1 逐条 |
| `life_state.last_update` 年龄 | 29.8 秒（22:30:47） | `py -3` 读文件 + `time.time()` |
| `hunger` / `thirst` / `energy` | **1.0 / 1.0 / 0.174** | 同上 |
| 最后一次主动消息 | **从未**（`last_at: null`） | `curl :8791/api/proactive-status` |
| push 队列 | **0 个文件**，`/api/push` 返回 `items` 空、`last` 为 0 | `find . -name push_queue.jsonl` + curl |
| 引擎 social_deficit | **0.2244**（`seek_connection` 门槛 0.55） | 复算 `initiative_engine.evaluate` |
| 静默降级面 | 615 行含 `except`，其中 **144 处 `except: pass`** | 脚本遍历 `runtime/fish_runtime` + `code` |
| 测试文件 | 17 个，**无一个**引用 `life_tick` / `metabolism_budget` / `mood_events` / `her_notes` | `grep -rln ... tests/` → NONE |

## 1. 上轮 23 条复核（逐条，不凭旧文档）

| 上轮# | 上轮结论 | 本轮现状 | 本轮编号 |
|---|---|---|---|
| A#1 状态无写手→永久 state_stale | 已修 | `life_state` 22:30:47 仍在写；`MAX_STATE_AGE=0.0` 检查禁用；实算 `state_age_sec=0.0` | 已修（但派生出 D-01） |
| A#2 自启不带数据根 | 已修（代码兜底） | `standalone_webchat.py:37-42` 无 env 时按 `data/lifekernel/state/life_state.json` 标记回退；复现 `marker exists: True`；计划任务动作**仍无 env**（`LysmorFishBrain` → `_schtasks_boot.py`），靠代码兜底 | 已修 |
| A#3 视频读 `code/video/config.json` | 已修 | `CONFIG_PATH` 已指 `data/video/config.json`（:110）；`_llm_api_key()` → `dsh_llm.key()`（:826）；`.logs/video.log:2891/2953` 出现成功的「日记 日常一条」 | 已修 |
| A#4 长期记忆只读 | **仍在** | `mode=ro` 三处（video :1275/1303/1411）；全仓无写入；待写队列文件根本不存在 | **D-06** |
| A#5 vendor 两模块缺失 | **仍在** | `runtime/fish_runtime/lifekernel/vendor/` 不存在；`.logs/fish.log` 计 `提醒解析模块缺失`×13、`fish_clean 缺失`×18 | **D-09** |
| A#6 push 队列无生产 | **仍在** | `push_queue.jsonl` 0 个文件；三条 `_push_append` 触发点全部上游断 | **D-04** |
| A#7 mood_events 路径不一致 | **路径已修，消费者仍缺** | houseviz `:40` 与 video `:812` 已同指 `data/state/mood_events.jsonl`（文件 3 条新记录）；但**全仓无读取方**，事件里的 deltas 从未应用 | 路径=已修 / **D-03** |
| A#8 `life_health.json` 有读无写 | **仍在** | 仅 `:72` 定义与 `:1231` 读取；`data/lifekernel/out/life_health.json` 不存在；`/api/system-alert` 实测 `active:false, status:ok` | **D-08** |
| A#9 周期任务无调度器 | **仍在** | `Get-ScheduledTask` 仅 `LysmorFishBrain`；无 nightly/persona/rhythm/backup 任务 | **D-06 / D-22** |
| A#10 hands 两套实现 | **仍在** | `open_entry.py:34` → `services/hands/server.py`（`:88` 返回 501）；真版 `code/lab/hands/hands_server.py:1304`；`services.ps1:31` 启的是真版 | **D-20** |
| A#11 笔记写进不存在的 code/state | 已修 | `video/server.py:403` → `data/state/her_notes.jsonl`；文件 2 条、22:26 更新 | 已修 |
| A#12 对话口径模块 import 指错 | 已修 | `:55` 指 `code/dialogue`；实跑 `import channel_spec` 成功（`CHANNELS/DEFAULT/limits/overlay`） | 已修 |
| A#13 决策日志无调用方 | **仍在** | `append_decision` 仅 `:409`（`__main__`）；`data/logs/initiative_decisions.jsonl` 不存在 | **D-11** |
| A#14 metabolism 零引用 | **仍在** | `grep -rn metabolism_budget` → 仅 `life_tick.py:39` 一句注释 | **D-15** |
| A#15 MEMFIX 目标文件已删 | **仍在（两个入口都断）** | `runtime/fish_runtime/tools/` 无 `memory_correct.py`；video 期望 `data/tools/memory_correct.py`，`data/tools` 不存在；webchat 的 `MEMFIX_TOOL`（:75）全文件仅 1 次出现 | **D-12** |
| A#16 kernel 队列只写不读 | **仍在** | `read_new`（`kernel_event_queue.py:30`）仅 `tests/` 调用；`mood_event_queue.jsonl` 35 行 / 4548B，无 TTL | **D-10** |
| A#17 dsh_turns 只写不读 | **仍在** | 写 `:436`；读方仅常量定义；文件 3 行 / 838B（19:45 停更） | **D-13** |
| A#18 仲裁日志只写不读 | **仍在** | `_blog`（:663-669）；无读取方；13 行 / 1690B | **D-14** |
| A#19 console 与 hands 撞 8010 | **仍在** | `services/console/server.py:12` 默认 `--port 8010`；全仓 0 引用；`services.ps1` 的 hands 亦 8010 | **D-21** |
| A#20 webchat 退役桩 | **仍在（低危）** | `code/webchat/server.py` → `standalone_server.main`；无启动方引用 | **D-19 / D-21 附** |
| A#21 `undefined/` 残留 | **仍在** | `undefined/temp/.../standalone_reminders.json`、`undefinedtemplysmor_r9_root/lifekernel/state/standalone_chat.db` | **D-24** |
| A#22 LLM 单点依赖 DSH | **主路径已收敛，回落路径仍在** | 活链路 `resolve()` 实测 `http://127.0.0.1:51049/__lysmor-companion/llm/v1`（回环）；但 `standalone_llm._derive_from_plain` 仍接受任意 https 外部 base | **D-16** |
| A#23 houseviz 967 次 tick failed | **已修，机制未变** | `grep -c tick failed` 仍 967（历史）；现日志尾部只有启动横幅；`house-state.json` 22:31 更新、`/api/house` 200 | 已修（机制见 **D-18**） |

## 2. P0：她「主动说话」这条链上的三个断点

### D-01 聊天意图结构性不可达：引擎永远选不出 `CHAT_INTENTS` 里的意图

| 字段 | 内容 |
|---|---|
| 编号 | D-01 |
| 位置(file:line) | `runtime/fish_runtime/lifekernel/initiative_engine.py:192-193`（loneliness/clinginess 从 life_state 读）、`:284-292`（seek_connection 需 social_deficit≥0.55）、`:293-316`（seek_water/seek_food/rest）、`:342-351`（chosen=max urgency）；`initiative_chat_policy.py:24`（CHAT_INTENTS）、`:64-67`（只看 chosen_intent）；`life_tick.py:93-95`（hunger/thirst 只增） |
| 现象（缺什么） | 两道独立的结构性缺口叠加：①`compute_drives` 读 `state['loneliness']` / `state['clinginess']`，但 `life_state.json` 里**没有这两个字段**（170 个 key 里没有），全仓也没有任何模块把它们持久化（`mood_prompt_core.py:537-567` 只是临时算给提示词看）→ `social_deficit` 恒 ≈0.2244，永远够不到 0.55，`seek_connection` 永不生成；②`hunger/thirst` 被 `life_tick` 单调抬到 1.0 且**无执行器回补**，`seek_water(0.9)` / `seek_food(0.9)` 恒压过 `continue_topic(≈0.62)` 与 `rest`，`chosen_intent` 永远是生理意图 → 策略最后一道门 `not_chat_intent` 恒定拒绝。**缺的是「聊天意图能赢」的排序/门槛设计，而不是阈值微调。** |
| 生产方→消费方 | `life_tick.integrate`（生产 state）→ `initiative_engine.compute_drives/evaluate`（消费）→ `initiative_chat_policy.decide` 只消费 `record['chosen_intent']`（`standalone_webchat._engine_proactive_decision:588-594`）→ `_proactive_loop:750-753` 直接 sleep 30 跳过 |
| 证据（命令/输出摘要） | 实算（只读 import）：`potential_action=True`，`chosen={'intent_kind':'seek_water','urgency':0.9}`，`drives.hunger=1.0 thirst=1.0 energy=0.174`，`appraisal.social_deficit=0.2244`，`intents=[(seek_water,0.9),(seek_food,0.9),(rest,0.804)]`；同一条记录把时间设在 09:00 → `{'allow': False, 'reason': 'not_chat_intent', 'intent': 'seek_water'}`；内存里把 hunger/thirst 改回 0.3 → `chosen=rest(0.805)`，仍 `not_chat_intent`。`grep -rn loneliness runtime code` 的写方只有 `fish_seed`（种子）与 `proactive_outcome.feedback`（只算不写）。 |
| 严重度(P0/P1/P2) | **P0** |
| 是否涉及算法 | **是**（意图生成与排序、社会需求权重、门控只看单一 chosen 而非候选集） |
| 最小验证方案（≤5 行命令） | `py -3 -c "import sys;sys.path[:0]=['runtime/fish_runtime/lifekernel','runtime/fish_runtime'];import initiative_bridge as b;r=b.read_decision();print(r['chosen_intent'],r['appraisal'])"`<br>`py -3 -c "import json;d=json.load(open('data/lifekernel/state/life_state.json',encoding='utf-8-sig'));print('loneliness' in d,'clinginess' in d,d['hunger'],d['thirst'])"`<br>`curl -s http://127.0.0.1:8791/api/proactive-status`（应见 `last_at: null`） |

### D-02 自主动作执行环缺失：`eat/drink/rest` 只有判定、没有执行方

| 字段 | 内容 |
|---|---|
| 编号 | D-02 |
| 位置(file:line) | `initiative_bridge.py:66-86`（`allowed_actions`）、`:89-91`（`decide`）；`life_tick.py:93-95`（只加不减）；`houseviz/server.py:736-767`（会走去冰箱/饮水机，但只写事件） |
| 现象（缺什么） | `allowed_actions` 是「引擎允许她自己去吃/喝/睡」的唯一裁决函数，但**生产代码零调用方**：`grep -rn allowed_actions` 只命中 `tests/test_initiative_bridge.py` 与 `initiative_bridge.__main__`。没有任何模块在放行后去改 `hunger/thirst/energy`（`last_meal/last_drink/last_fridge_eat_at/last_water_dispenser_at` 全停在 0），所以 `hunger` 会被 `life_tick` 顶到 1.0 并**永久贴顶**。houseviz 会真的走到饮水机前，但 `_write_event('water_drink')` 只写 `mood_events.jsonl`，**不回写 life_state**。缺的是「放行 → 执行 → 回补 → 落盘」这一段。 |
| 生产方→消费方 | 生产：`initiative_engine.evaluate` 产出 `intents`（含 seek_food/seek_water/rest）→ `initiative_bridge.allowed_actions` 转为 `{eat,drink,rest}` → **无消费者**；`life_tick` 只负责抬升，没有任何一方负责下降 |
| 证据（命令/输出摘要） | `grep -rn 'allowed_actions|seek_food|seek_water' --include=*.py runtime code` → 除测试外只有定义与策略过滤；`life_state.json` 连续观测 `hunger=1.0 thirst=1.0`（22:30 / 22:41 两次读取相同，`last_meal=0 last_drink=0 last_fridge_eat_at=0 last_water_dispenser_at=0`）；`data/state/mood_events.jsonl` 出现 3 条 `water_drink` 而 `thirst` 仍 1.0 |
| 严重度(P0/P1/P2) | **P0** |
| 是否涉及算法 | **是**（需求—动作—回补的闭环；缺执行器等于代谢模型只做了「涨」） |
| 最小验证方案（≤5 行命令） | `grep -rn 'allowed_actions' --include=*.py runtime code \| grep -v test`（预期只有定义）<br>`py -3 -c "import json;d=json.load(open('data/lifekernel/state/life_state.json',encoding='utf-8-sig'));print(d['hunger'],d['thirst'],d['last_meal'],d['last_drink'])"`（间隔 10 分钟再跑一次，值只增不减） |

### D-03 情绪反馈通道只写不读：`mood_events.jsonl` 的 deltas 没有消费者

| 字段 | 内容 |
|---|---|
| 编号 | D-03 |
| 位置(file:line) | 写：`code/houseviz/server.py:40`（`EVENTS_OUT`）、`:777-783`（`_write_event`）、`:606/:613/:725/:743/:763`；`code/video/server.py:811-812`、`:3329-3333`、`:3482-3486`（带 `oxytocin/valence/irritability/cortisol` deltas）；读：**无** |
| 现象（缺什么） | `mood_events.jsonl` 里的事件有两种语义：houseviz 的「她做了什么」（`water_drink/fridge_meal/balcony/bedside_drink/bed_need`），和 video 的「情绪增量」（`self_play` 带 `oxytocin:+0.05, valence:+0.02, cortisol:-0.02`）。**全仓没有任何模块读取这个文件并应用 deltas**：`grep -rn mood_events` 只找到写入与常量。docstring 声称「插件下一轮心跳读走并删掉」，但插件源码里 `grep -rn mood_events dsh-plugin/.../src` → 0 命中。结果：她摸头、他在旁边、她喝水这些「真实发生的事」永远不会改变她的情绪；文件还无 TTL、无轮转。 |
| 生产方→消费方 | 生产：houseviz tick / video `_pet_touch_mood` / video `dad_here` 循环 → `data/state/mood_events.jsonl`（3 行，22:26）→ **消费方不存在**（既无 Python 读方，也无插件读方） |
| 证据（命令/输出摘要） | `find . -name mood_events.jsonl` → `data/state/mood_events.jsonl`（203B / 3 行，全为 `water_drink`）；`grep -rn mood_events --include=*.py code runtime` → 只有写入与常量；`grep -rn mood_events dsh-plugin/lysmor-companion/src dsh-plugin/lysmor-companion/lib` → **空**；`life_state.oxytocin` 全程 0.62 不变 |
| 严重度(P0/P1/P2) | **P0** |
| 是否涉及算法 | **是**（情绪反馈闭环：事件→delta→状态→语气，中间整段缺失） |
| 最小验证方案（≤5 行命令） | `grep -rn 'mood_events' --include=*.py runtime code`（数读取方，预期 0）<br>`tail -2 data/state/mood_events.jsonl`<br>`py -3 -c "import json;print(json.load(open('data/lifekernel/state/life_state.json',encoding='utf-8-sig'))['oxytocin'])"` |

## 3. P1：13 条（链路存在但缺一端）

| 编号 | 位置(file:line) | 现象（缺什么） | 生产方→消费方 | 证据（命令/输出摘要） | 严重度 | 是否涉及算法 | 最小验证方案（≤5 行命令） |
|---|---|---|---|---|---|---|---|
| D-04 | `standalone_webchat.py:64,890-907`（push 写）、`:550-560`（balance 恒 `None`）、`:734-793`（主动循环）、`:1246-1270`（/api/push 读） | 主动消息的**唯一生产者**是 `_proactive_loop`，它被 D-01 挡死；另两条 `_push_append` 触发点也断：余额分支因「全走 DSH」恒返回 `None`（不会再产生「饭钱只剩…」），提醒分支因 vendor 缺失不登记。push 文件从未被创建 | `_push_append` → `data/webchat/push_queue.jsonl`（**不存在**，`data/webchat` 目录都没有）→ `/api/push` → 插件 | `find . -name push_queue.jsonl` → 0；`curl :8791/api/push` → `{'items':[],'last':0}`；`curl :8791/api/proactive-status` → `last_at: null` | P1 | 否 | `ls data/webchat`（应 No such file）<br>`curl -s :8791/api/push`<br>`grep -n '_push_append(' runtime/fish_runtime/lifekernel/standalone_webchat.py` |
| D-05 | `outcome_tracker.py:28-31`（需 `LYSMOR_OUTCOME_ENABLED=1`）、`:112-157`；`standalone_webchat.py:602,690-703`；启动脚本 `services.ps1:38,103`、`重启并验证.cmd:15` | 主动消息的「后果学习」整条链默认关闭，**且没有任何启动方注入该环境变量**：`mark_pending/on_user/expire` 全部 no-op，`proactive_pending.json`、`proactive_outcome.jsonl` 从未生成；`proactive_feedback` 事件（还要 `LYSMOR_OUTCOME_APPLY=1`）也永不写。arbiter 的 `outcome_*_multiplier` 因此恒为 1.0，「被忽略就收敛」不存在 | `OUTCOME_TRACKER.mark_pending` → `proactive_pending.json`（无）→ `on_user/expire` → `proactive_outcome.jsonl`（无）→ `behavior_arbiter` 权重（无输入） | `ls data/lifekernel/state/proactive_pending.json data/logs/proactive_outcome.jsonl` → 都不存在；`data/logs/behavior_arbiter.jsonl` 每行 `outcome_enabled:false, outcome_apply:false`；`grep -rn LYSMOR_OUTCOME` 只有代码默认值 | P1 | **是**（强化/习惯化反馈缺失） | `grep -n LYSMOR_OUTCOME dsh-plugin/lysmor-companion/scripts/services.ps1 重启并验证.cmd`（预期 0）<br>`tail -1 data/logs/behavior_arbiter.jsonl` |
| D-06 | `code/video/server.py:1275,1303,1411`（`mode=ro`）；`code/video/bridge.py:13,62-99`；`code/tools/nightly_brain.py:21`；`code/video/pending_store.py:29` | 长期记忆**写入链三段全断**：①库只读（无任何 `INSERT INTO livingmemory`）；②待写队列 `pending_memories.json` **从未生成**（只有 1 字节的 `.lock`；`.logs/video.log` 里 `对话已入队待总结` **0 条**，说明 `_stage_turn→_flush_staged` 从未成功落队过）；③唯一潜在消费者 `nightly_brain.py` 读的是 `data/video/pending_memories.json`（**路径与生产方 `code/video/` 不一致**），且它没有调度器（A#9） | 生产：video 对话/陪玩/日记 → `pending_memories.json`（生产者路径 `code/video/`）；消费：`nightly_brain`（路径 `data/video/`，CLI-only）→ `livingmemory.db`（无写方） | `ls code/video/pending_memories.json*` → 只有 `.lock`；`grep -c '入队|待总结' .logs/video.log` → 0；`grep -rn 'INSERT INTO livingmemory'` → 0；`docs/state-ownership.md` 亦未登记写手 | P1 | **是**（记忆固化/衰减策略无输入） | `ls -la code/video/pending_memories.json*`<br>`grep -c '入队|待总结' .logs/video.log`<br>`grep -rn 'INSERT INTO livingmemory' --include=*.py code runtime` |
| D-07 | `code/video/bridge.py:11-12,44-53`（写 `code/video/`）；`standalone_webchat.py:77-78,831-850`（读 `data/video/`） | 「她记得最近和你在视频里说过什么」这条**活动上下文永久为空**：生产方写 `code/video/video_recent.json`，鱼脑读 `data/video/video_recent.json`（目录不存在）。失败被 `LOG.debug` 吞（`:840/:849`），调用方拿空字符串当「没有活动」继续拼提示词——典型的「路径错 + 静默降级」 | `bridge.append_video/append_legacy` → `code/video/video_recent.json`（118B，22:24 在更新）→ **读方指向 `data/video/`** | `ls -la code/video/video_recent.json`（存在）vs `ls data/video`（No such file）；`grep -n 'VIDEO_RECENT|QQ_RECENT' runtime/fish_runtime/lifekernel/standalone_webchat.py` → `:77-78` | P1 | 否 | `ls data/video`（预期不存在）<br>`ls -la code/video/video_recent.json`<br>`tail -1 code/video/video_recent.json` |
| D-08 | `standalone_webchat.py:72-73`（常量）、`:1228-1245`（唯一读取） | 系统健康灯**永远绿**：`life_health.json` 与 `ERROR_REPORT.txt` **都没有写方**（grep 只命中定义与读取），`/api/system-alert` 只能走 `except` → 恒定 `active:false, status:ok`；读失败时还用 `LOG.debug` 吞（`:1244`），连「健康文件缺失」这件事本身都不可见。内核挂死、代谢异常、记忆写失败都不会浮现 | 应有写方（不存在）→ `life_health.json` → `/api/system-alert` → 插件三态灯 | `ls data/lifekernel/out/` → 只有 `mood_event_queue.jsonl`；`curl :8791/api/system-alert` → `{'active':false,'at':0,'status':'ok','text':''}` | P1 | 否 | `ls data/lifekernel/out/life_health.json`（应缺失）<br>`curl -s :8791/api/system-alert`<br>`grep -rn LIFE_HEALTH_FILE --include=*.py runtime` |
| D-09 | `standalone_webchat.py:112-121`（`_parse_reminder=None`）、`:910-934`（登记）、`:937-960`（到期循环）、`:65`（`standalone_reminders.json`） | 「提醒我…」**100% 失效**且**静默**：`vendor/fish_remind_core.py` 与 `vendor/fish_clean.py` 都不存在（整个 `vendor/` 目录没有），`_add_reminder` 直接 `return None` 并把这句话交给普通 LLM 闲聊；`standalone_reminders.json` 从未生成；到期循环在空列表上空转。用户以为自己被记住了，实际什么都不会发生 | 用户「提醒我 X」→ `_add_reminder`（返回 None）→ **不登记**；`_reminder_loop` 读空文件 | `ls runtime/fish_runtime/lifekernel/vendor` → No such file；`grep -oE '提醒解析模块缺失|fish_clean 缺失' .logs/fish.log \| sort \| uniq -c` → 13 / 18；`ls data/lifekernel/state/standalone_reminders.json` → 无 | P1 | 否 | `ls runtime/fish_runtime/lifekernel/vendor`<br>`grep -c '提醒解析模块缺失' .logs/fish.log`<br>`ls data/lifekernel/state/standalone_reminders.json` |
| D-10 | `kernel_event_queue.py:18-27`（写）、`:30-55`（读）；`chat_context.py:71-77`；`standalone_webchat.py:67,181-183,212` | 内核事件队列**只写不读**：`read_new` 有完整实现（半行保护、截断重置），但**只在 `tests/test_kernel_event_queue.py` 被调用**；生产侧每轮聊天 append 一条，文件无 TTL、无清理、无消费者。设计里的「事件→行为」只完成了生产端 | `_kernel_notice`（每次 `_save_turn` / `/api/turn`）→ `data/lifekernel/out/mood_event_queue.jsonl` → **无读取方** | 文件 35 行 / 4548B（22:24 仍在长）；`grep -rn read_new --include=*.py runtime code` → 仅定义 + tests | P1 | 否 | `grep -rn read_new --include=*.py runtime code`<br>`wc -l data/lifekernel/out/mood_event_queue.jsonl` |
| D-11 | `initiative_engine.py:372-377`（`append_decision`）、`:399-409`（仅 `__main__` 调用） | 主动性决策**没有任何可审计轨迹**：`append_decision` 只被 CLI 的 `main()` 调用，proactive loop 不写；`initiative_decisions.jsonl` 不存在。排障时只能像本轮这样现场复算，无法回答「她昨晚为什么没说话」 | `evaluate()` 结果 → `append_decision`（无生产调用）→ `data/logs/initiative_decisions.jsonl`（不存在） | `grep -rn append_decision --include=*.py runtime` → 2 处都在同文件；`ls data/logs/initiative_decisions.jsonl` → 无 | P1 | 否 | `grep -rn append_decision --include=*.py runtime`<br>`ls data/logs/initiative_decisions.jsonl` |
| D-12 | `code/video/server.py:615`（`MEMFIX_TOOL`）、`:623-629`（`_memfix_tool`）、`:641-689`（`memory_fix_reply`）；`standalone_webchat.py:75` | 「纠正记忆」两条入口都指向**不存在的文件**：video 侧 `MEMFIX_TOOL = <data>/tools/memory_correct.py`（`data/tools` 不存在），`create_subprocess_exec` 会以「python 打不开文件」失败，`_memfix_tool` 返回 None → 回复「工具没返回结果」；webchat 侧的 `MEMFIX_TOOL` 指向 `runtime/fish_runtime/tools/memory_correct.py`（目录里只有 `vision_gateway.py`），且该常量**全文件零引用**（`_memfix` 走的是直连只读 SQL） | 用户「纠正 X => Y」→ `_memfix_tool` → `data/tools/memory_correct.py`（不存在）→ 失败文案 | `ls data/tools` → No such file；`ls runtime/fish_runtime/tools` → 只有 `vision_gateway.py`；`grep -n MEMFIX_TOOL runtime/fish_runtime/lifekernel/standalone_webchat.py` → 仅 `:75` | P1 | 否 | `ls data/tools runtime/fish_runtime/tools`<br>`grep -n MEMFIX_TOOL runtime/fish_runtime/lifekernel/standalone_webchat.py` |
| D-13 | `standalone_webchat.py:80`（常量）、`:431-442`（写）、`:1352-1366`（`/api/turn`） | DSH 会话镜像**只写不读**：写方存在且插件在调 `/api/turn`（旁证 `bridge.js:195`），但仓内**没有任何读取方**；`/api/today-summary` 统计的是 `standalone_chat.db`，DSH 会话不计入。文件 3 行 / 838B，19:45 后停更也无告警 | 插件 `POST /api/turn` → `data/state/dsh_turns.jsonl` → **无读取方/无 TTL** | `grep -rn dsh_turns` → 仅 `:80` 常量；文件 3 行 838B | P1 | 否 | `grep -rn dsh_turns --include=*.py --include=*.js .`（排除 docs/tests）<br>`wc -l data/state/dsh_turns.jsonl` |
| D-14 | `standalone_webchat.py:598,663-669`（`_blog`）、`:738-742`（startup）、`:763-767`（每轮） | 行为仲裁日志**只写不读**：`behavior_arbiter.choose` 是纯计算，不读日志；仓内无面板/接口消费它。「她为什么选择沉默」无法回溯，只能靠现场复算 | `_blog` → `data/logs/behavior_arbiter.jsonl` → **无读取方** | 13 行 / 1690B（22:26）；`grep -n 'open(|json.load' runtime/fish_runtime/lifekernel/behavior_arbiter.py` → 0 命中 | P1 | 否 | `grep -rn behavior_arbiter.jsonl --include=*.py runtime code`<br>`wc -l data/logs/behavior_arbiter.jsonl` |
| D-15 | `runtime/fish_runtime/lifekernel/metabolism_budget.py` 全文 | 代谢预算模块**零引用**：`grep -rn metabolism_budget` 只命中 `life_tick.py:39` 的一句注释。它的 `step()`/`intake_amounts()`/`ACTION_COST` 全部无人调用；`docs/state-ownership.md:11` 却仍把它写成 energy/water/glucose/hunger/thirst 的**唯一 owner**。结果：库存不演化、动作无成本、吃喝无收益 | 无生产方 → 无消费方（纯参考实现） | `grep -rn metabolism_budget --include=*.py --include=*.js .` → 1 条注释（排除 .bak 与 docs） | P1 | **是**（资源预算模型完全未接线） | `grep -rn metabolism_budget --include=*.py runtime code`<br>`sed -n '39p' runtime/fish_runtime/lifekernel/life_tick.py` |
| D-16 | `runtime/fish_runtime/lifekernel/standalone_llm.py:58-100`（`_derive_from_plain`）、`:103-119`（`load_config` 回落）、`:140-167`（`resolve` 允许 https）；`configure.py:28-43`（`DEFAULTS` 默认 `https://api.deepseek.com`）、`:270-296`（`optimize_identity` 直连外部）；活链路 `standalone_webchat.py:253,479,521` | **外部 LLM 回落路径仍然存在**（当前未触发）：①`load_config` 在 `llm_config.json` 不可用时回落仓库 `config.json` 的 `llm.api_key/base_url`，`_derive_from_plain` 明确接受 `https://` 外部 base，`resolve` 也只校验 https 或回环——一旦插件没写/写坏端点，鱼脑会**静默切回外部 DeepSeek**（与「本机不留第二个大脑」直接冲突）；②`configure.py` 仍以 DeepSeek 为默认供应商并写 `config.json`，`optimize_identity` 用用户 key 直连外部；③`tests/test_standalone_llm_provider.py:47-57` 把「https 外部 base 能解析」**固化成了期望行为** | 生产：`configure.py` 写 `config.json` → 消费：`standalone_llm.load_config` 回落 → `_reply/_stream_reply` 直连外部 | 实测活路径 `resolve()` → `http://127.0.0.1:51049/__lysmor-companion/llm/v1`（回环，OK）；`ls config.json` → 不存在（所以当前未触发）；`grep -n DEFAULTS -A5 configure.py` 见 `api_key` 空 + `https://api.deepseek.com` | P1 | 否（但属架构红线） | `ls config.json`（当前不存在）<br>`py -3 -c "import sys;sys.path[:0]=['runtime/fish_runtime/lifekernel'];import standalone_llm as s;c=s.load_config(s.CONFIG);print(s.resolve(c,s.default_provider_id(c))['api_base'])"`<br>`grep -n base_url configure.py \| head` |

## 4. P2：11 条（清账与治理）

| 编号 | 位置(file:line) | 现象（缺什么） | 生产方→消费方 | 证据（命令/输出摘要） | 严重度 | 是否涉及算法 | 最小验证方案（≤5 行命令） |
|---|---|---|---|---|---|---|---|
| D-17 | `initiative_engine.py:160-165`、`bridge_api.py:97-101`、`standalone_webchat.py:305-313/438-441/1243-1244/1267-1268`；全仓 144 处 `except: pass` | 静默降级面过大，且**关键链上也有**：`build_input` 吞掉 `life_tick` 导入/积分失败（状态退回未积分），`read_decision` 把坏状态**报成 asleep**（不是 error），`_record_dsh_turn` 吞掉 kernel 事件写失败，`/api/system-alert` 吞掉健康文件读失败。断链只能靠人工数日志发现 | 各异常点 → 降级返回值（调用方当作成功/正常） | 脚本遍历：`except` 615 处，`except: pass` 144 处；`grep -n 'except Exception' runtime/fish_runtime/lifekernel/initiative_engine.py` → `:164` | P2 | 否 | 见 §10 脚本<br>`sed -n '160,166p' runtime/fish_runtime/lifekernel/initiative_engine.py` |
| D-18 | `code/houseviz/server.py:852-858` | 后台 tick 异常只 `print('[house] tick failed: %s')`：**无时间戳、无计数、无告警、无健康面**。上轮 967 条就是这么攒出来的（当时无法界定发生时长）。当前 tick 已正常，但**机制没变**，下次同样的静默仍会发生 | `HOUSE.tick()` 异常 → stdout → `.logs/houseviz.log`（无时标） | `grep -c 'tick failed' .logs/houseviz.log` → 967（历史）；`tail` 只见启动横幅；`grep -n 'tick failed' -B2 code/houseviz/server.py` | P2 | 否 | `grep -c 'tick failed' .logs/houseviz.log`<br>`head -3 .logs/houseviz.log`（无时标）<br>`curl -s -o /dev/null -w '%{http_code}' :8007/api/house` |
| D-19 | video：`/api/pico_look` `/api/pico_probe` `/api/debug/clients` `/api/screen/watch` `/api/voice_enroll/start` `/api/voice_enroll/cancel`；hub：`/api/brain-graph` `/api/brain-node` `/api/brain-recent` `/api/brain-stats` `/api/runtime/{action}` `/lvb/{name}` | **有实现、无调用方**的接口一批（仓内除定义处 0 命中）：视觉 Pico、调试客户端、屏幕监听、声纹登记、hub 的 brain-* 与 `/lvb/` 静态、`/api/runtime/{action}`。属于「实现留在了代码里，前端/调用方已经没了」 | 各 `api_*` 处理器 → 无调用方 | 逐条 `grep -rl -F <路径>`（排除 docs/.agent-teams/evidence）：以上均只命中自身 `server.py`；`/lvb/` 仅 `hub/server.py:774` | P2 | 否 | `grep -rn '/api/pico_look|/api/voice_enroll/start|/api/brain-graph' --include=*.js --include=*.html code dsh-plugin/lysmor-companion/src` |
| D-20 | `open_entry.py:34` vs `dsh-plugin/.../services.ps1:31`；`services/hands/server.py:88`；`code/lab/hands/hands_server.py:1304,1328` | 「她的手」两套实现且**启动入口指向占位版**：用「打开入口」拉起时 8010 是 501 占位服务（不注入键鼠），而真执行版在 `code/lab/hands/`。video 的 `_hands_do` 与 hub 权限面板都会因此拿到错误能力 | `open_entry.py` → `services/hands/server.py`（501）；`services.ps1` → `code/lab/hands`（真） | `open_entry.py:34` 原文；`services/hands/server.py:88` 返回 501；`services.ps1:31` 写 `code/lab/hands/hands_server.py` | P2 | 否 | `grep -n hands open_entry.py dsh-plugin/lysmor-companion/scripts/services.ps1`<br>`grep -n 501 services/hands/server.py` |
| D-21 | `services/console/server.py:12`；`standalone_webchat.py:76`（`ARMED`） | 死代码与死常量：`services/console` 全仓 0 引用，默认 `--port 8010` 与 hands 相撞（谁先起谁占，后起静默失败）；`ARMED`（`OFFICIAL_WRITER_ARMED`）定义后无人读写；`code/webchat/` 退役桩仍可被误启动成第二个聊天口 | 无启动方 | `grep -rn services/console` → 0 命中；`grep -n ARMED runtime/fish_runtime/lifekernel/standalone_webchat.py` → 仅 `:76`；`services/console/server.py:12` 文本 | P2 | 否 | `grep -rn 'services/console' --include=*.py --include=*.ps1 --include=*.cmd .`<br>`grep -n ARMED runtime/fish_runtime/lifekernel/standalone_webchat.py` |
| D-22 | `code/tools/check_memory_sync.py:20-22,48-49`；`code/tools/persona_play.py:34`；`code/tools/*.py` 的 `r'data/...'` 常量 | CLI 工具层**路径全部过期**：检查器要检查 `data/tools/recall.py` 与 `data/video/server.py`（两者都不存在）→ 这项检查**恒定 ❌**，属假阴性；`persona_play.py` 的 `HOUSE_EV` 仍指 `code/houseviz/mood_events.jsonl`（已迁到 `data/state/`）；大量 `r'data/...'` 依赖 cwd=仓库根 | 工具 → 不存在的路径（静默返回空/❌） | `ls data/tools data/video` → 都不存在；`sed -n '48,49p' code/tools/check_memory_sync.py`；`grep -n HOUSE_EV code/tools/persona_play.py` → `:34` | P2 | 否 | `sed -n '48,49p' code/tools/check_memory_sync.py`<br>`ls data/tools data/video` |
| D-23 | `tests/`（17 文件）；`tests/test_initiative_bridge.py:26-45`；`tests/test_kernel_event_queue.py:36-60`；`tests/test_outcome_tracker.py`；`tests/test_standalone_llm_provider.py:47-57` | **测试资产与真实路径倒挂**：有断言的接口没人用（`allowed_actions`、`read_new`、`OutcomeTracker` 全在生产侧无消费者），真在用的**没有断言**——本轮改动的核心 `life_tick.py`（唯一写手、积分/半衰期/原子落盘）**0 个测试**；`metabolism_budget`/`mood_events`/`her_notes` 也无测试。另外 `test_standalone_llm_provider` 把「外部 https 可解析」写成期望，等于给 D-16 上了保险 | 测试 → 未被使用的模块；生产路径 → 无测试 | `grep -rln 'life_tick|metabolism_budget|mood_events|her_notes' tests/` → **NONE**；`grep -rn 'allowed_actions' tests/test_initiative_bridge.py`；`grep -n read_new tests/test_kernel_event_queue.py` | P2 | 否 | `grep -rln life_tick tests/`（预期空）<br>`grep -n 'allowed_actions|read_new' tests/*.py` |
| D-24 | 仓库根 `undefined/`、`undefinedtemplysmor_r9_root/` | 路径拼接把未定义变量写进路径的残留**仍未清理**：`undefined/temp/lysmor_r9_root/lifekernel/state/standalone_reminders.json`、`undefinedtemplysmor_r9_root/lifekernel/state/standalone_chat.db`；全仓 `grep -rn lysmor_r9_root` 仍 0 命中，生成脚本无法定位 | 未知脚本 → 裸目录 | `ls undefined undefinedtemplysmor_r9_root`；`find undefined -type f` | P2 | 否 | `find undefined undefinedtemplysmor_r9_root -type f`<br>`grep -rn lysmor_r9_root --include=*.py .` |
| D-25 | `initiative_engine.py:260`（`quiet_start=23, quiet_end=8`，整数）vs `initiative_chat_policy.py:16-17,27-32`（`22.5/8.5`，分钟精度） | **同一件事两套口径**：引擎的 `potential_action` 用 23–8 判静默，策略用 22:30–8:30；22:30–23:00 与 8:00–8:30 两个窗口里两边结论相反（引擎说「可行动」，策略说「静默」）。`would_act_reason` 与策略 `reason` 也会给出不同解释 | `evaluate.potential_action` → 策略 `below_action_threshold` 分支 | `sed -n '260p' initiative_engine.py`；`sed -n '16,17p' initiative_chat_policy.py`；`sed -n '323,330p' initiative_engine.py` | P2 | **是**（静默窗口边界） | `grep -n quiet_start runtime/fish_runtime/lifekernel/initiative_engine.py`<br>`grep -n QUIET_START runtime/fish_runtime/lifekernel/initiative_chat_policy.py` |
| D-26 | `docs/state-ownership.md:11-12,39-40` vs `life_tick.py:93-95,122-138` | **契约文档与代码冲突（新引入）**：文档写「`life_state` 的 energy/hunger/thirst 唯一 owner 是 `metabolism_budget.step()`（当前未接线）」且「当前没有正式写 life_state 的 writer」；但本轮修复让 `life_tick` 成了唯一写手并直接写 `hunger/thirst/energy`，**既不在 owner 表里，也违反文档第 3 条「feedback 不得写 hunger/thirst」**。这不是「文档过期」这么轻：后续任何人按文档接线都会变成第二写手 | 文档口径 → 后续实现 | `sed -n '11,13p;39,41p' docs/state-ownership.md`；`sed -n '93,95p;122,138p' runtime/fish_runtime/lifekernel/life_tick.py` | P2 | 否（治理） | `sed -n '11,13p' docs/state-ownership.md`<br>`sed -n '93,95p' runtime/fish_runtime/lifekernel/life_tick.py` |
| D-27 | `standalone_webchat.py:71`（`LAST_USER = {'at': time.time()}`）、`:1377`（`/api/send` 刷新）、`:588-594`（传给策略）；`initiative_chat_policy.py:20,60-61` | **进程启动时间被当成「用户刚说话」**：`LAST_USER` 在 import 时初始化为当前时间，策略的 `MIN_USER_ACTIVE_GAP=1800` 因此把**每次重启后的前 30 分钟**都判成 `user_just_spoke`。语义错误（「她刚醒」≠「你刚说话」），会让重启后的主动窗口白等半小时 | 进程启动 → `LAST_USER.at` → 策略 `user_just_spoke` | `sed -n '71p'` 原文；本机 fish 启动 22:26:17（`behavior_arbiter` startup `1797344777`），22:44 时 `now-start=1110s < 1800` → 若不在静默时段会被这条挡 | P2 | **是**（门控语义） | `sed -n '71p' runtime/fish_runtime/lifekernel/standalone_webchat.py`<br>`py -3 -c "import time;print(1797344777, time.time())"` |

## 5. 主动链端到端：断在哪一段（对应任务第 6 项）

| 段 | 位置 | 现状 | 断点 |
|---|---|---|---|
| ① 生命状态 | `life_tick.py` 积分 + `persist` | ✅ 在写（22:30:47，age 29.8s） | — |
| ② 引擎决策 | `initiative_engine.evaluate` | ⚠️ 能算，但 `social_deficit=0.2244`、`chosen=seek_water` | **D-01 / D-02** |
| ③ 策略门控 | `initiative_chat_policy.decide` | ❌ 白天也会 `not_chat_intent`；夜里 `quiet_hours` | **D-01** |
| ④ push 生产 | `_push_append` → `data/webchat/push_queue.jsonl` | ❌ 文件不存在，从未生成 | **D-04** |
| ⑤ push 读取 | `GET /api/push` | ✅ 接口可用，恒 items 空 | 被 ④ 拖空 |
| ⑥ 投递进会话 | 插件（不在本次范围） | 未验证 | 见 §9 |

### 5.1 门控逐条抄出（代码顺序）与实际取值

| # | 门控 | 代码 | 当前实际取值 | 本轮判定 |
|---|---|---|---|---|
| 1 | 状态年龄 | `initiative_chat_policy.py:44-51`，`MAX_STATE_AGE = 0.0`（`:23`） | `state_age_sec = 0.0`；阈值 0 = 该拒绝被禁用 | 通过（A#1 已修） |
| 2 | 睡着 | `:52-53` | `drives.asleep = false` | 通过 |
| 3 | 静默时段 | `:16-17,54-55`（22.5–8.5） | 审计时 22:41 → 在窗口内 | **挡（此刻）**；09:00 模拟则进入下一道 |
| 4 | 每日配额 | `:56-57`，`MAX_PER_DAY = 1` | `daily_count = 0`（push 文件不存在） | 通过 |
| 5 | 最小间隔 | `:58-59`，`MIN_PROACTIVE_GAP = 14400` | `standalone_proactive.last_at` 不存在 → 0 | 通过 |
| 6 | 用户刚说话 | `:20,60-61`，`MIN_USER_ACTIVE_GAP = 1800` | `LAST_USER.at` = 进程启动 22:26:17 → 1110s | **挡（D-27）**，重启后 30 分钟内恒挡 |
| 7 | 行动阈值 | `:62-63` | `potential_action = true`（top 0.9 ≥ 0.62） | 通过 |
| 8 | 聊天意图 | `:24,64-67`，`CHAT_INTENTS = {continue_topic, seek_connection}` | `chosen_intent = seek_water` | **挡（D-01，结构性）** |

> 结论：即使把时钟拨到白天、绕过 D-27，仍然停在 #8。这条链**不是「偶尔不主动」，是「按构造不可能主动」**。

## 6. ① 按 ROI 排序的修复顺序

| 序 | 动作 | 关掉的条目 | 为什么排这里（ROI 依据） | 验证门（必须真跑） | 代价 |
|---|---|---|---|---|---|
| R1 | 接「自主动作执行环」：`allowed_actions` 放行后真正回补 `hunger/thirst/energy` 与 `last_meal/last_drink`，并把 `metabolism_budget` 或等价模型接成唯一库存 owner | D-02、D-15 | 不修它，`hunger/thirst` 永远 1.0，chosen 永远是生理意图——后面所有主动性改动都会被这一条吃掉 | `hunger` 在 2 小时内可从 1.0 降到 <0.5；`last_meal/last_drink` 出现非零时间戳 | 中 |
| R2 | 让聊天意图可达：把 `social_deficit` 的输入接上真实来源（持久化 loneliness/clinginess，或直接用 `mood_prompt_core._derived` 的现算值），并让策略看**候选集**而不是单一 `chosen_intent` | D-01、D-25、D-27 | 这是「她能不能开口」的总闸；顺手把三处口径（静默窗口、LAST_USER 语义）对齐，避免下次又被误判 | 09:00 复算 `allow=True, reason=state_driven`；改前必须 `allow=False` | 中 |
| R3 | 打开并接线 outcome（`LYSMOR_OUTCOME_ENABLED/APPLY` 由启动方显式注入），把 `proactive_feedback` 接到情绪/权重 | D-05 | 没有后果学习，主动频率永远靠硬阈值；而且这是「不制造负担」的唯一反馈来源 | `proactive_pending.json` 在发出一条主动后出现，600s 后转 `proactive_outcome.jsonl` | 低 |
| R4 | 给 `mood_events.jsonl` 接消费者：读增量、应用 deltas、按 id 或字节偏移删除/归档 | D-03、D-10、D-14 | 让「她摸到你的手/喝到水」真的改变情绪；同一套消费器可顺带消化 kernel 事件与仲裁日志 | `oxytocin/valence` 在事件后变化；文件被消费后不再单调增长 | 中 |
| R5 | push 生产打通后立刻补「投递确认」：`/api/push` 有数据只是第一步 | D-04 | 前端消费不可见，但**没有数据时讨论投递没有意义**；先让队列真的产出 | `push_queue.jsonl` 出现 ≥1 条且 `/api/push` 返回 | 低 |
| R6 | 可见性三件套：`life_health` 写方 + `ERROR_REPORT` + 提醒 vendor | D-08、D-09、D-17 | 这三条决定「坏了能不能被看见」。现在健康灯恒绿、提醒恒静默，问题只能靠人工数日志 | `/api/system-alert` 在注入故障时 `active:true`；或明确告知提醒不可用 | 低 |
| R7 | 长期记忆写入（需先定口径，见 §8） | D-06、D-13 | 记忆库现在只减不增；但「谁写」是产品口径，不能由工程顺手决定 | `livingmemory.db` 出现新 `documents` 行；`pending_memories.json` 消到 0 | 中 |
| R8 | 路径与死代码清账 | D-07、D-12、D-19、D-20、D-21、D-22、D-24 | 都是低风险但会持续误导：活动上下文恒空、纠正记忆必然失败、501 占位被当成真能力 | 对应 `file:line` 指向真实存在的文件；死端点删除或补调用方 | 低 |
| R9 | 测试补洞与契约收口 | D-23、D-26 | `life_tick` 是新的单写手却没有测试；`state-ownership.md` 与代码冲突会让下一个人写出第二写手 | 新增 `test_life_tick`（积分/上限/原子写/重复调用不变性）；文档 owner 表更新 | 低 |
| R10 | 外部 LLM 回落路径关闭 | D-16 | 当前未触发，但它是「本机只有一个大脑」这条红线的漏口；越晚关越可能在某次插件故障时静默出网 | `_derive_from_plain` 拒绝非回环 base；`test_standalone_llm_provider` 改为断言拒绝 | 低 |

## 7. ② 本轮复核后「已确认修好」的清单（附证据）

| 上轮# | 判据 | 本轮证据 |
|---|---|---|
| A#1 | 状态文件有活写手，且不再因「文件旧」拒绝主动 | `data/lifekernel/state/life_state.json` mtime **22:30:47**，`age_sec=29.8`；`initiative_chat_policy.py:23` `MAX_STATE_AGE=0.0`；实算 `state_age_sec=0.0`；`curl /api/proactive-status` → `live:true, last_tick_at` 新鲜 |
| A#2 | 无 env 时也能找到数据根 | `standalone_webchat.py:37-42` 以 `data/lifekernel/state/life_state.json` 为标记回退；复现：`repo data: D:/DSH-PLUGIN/Lysmor/data`、`marker exists: True`（`env -u LYSMOR_DATA_DIR -u FISH_DATA_ROOT -u FISH_ROOT`）。注：计划任务动作仍无 env，靠代码兜底 |
| A#3 | 视频 LLM 不再裸 `KeyError`，日记能写 | `CONFIG_PATH` → `data/video/config.json`（`:110`）；`_llm_api_key()` → `dsh_llm.key()`（`:826`）；`.logs/video.log` 在 `2852-2854` 的最后一条旧错之后，`2891`/`2953` 出现**成功的**「[日记] 日常一条」，`data/state/her_notes.jsonl` 22:26 仍在更新 |
| A#7（仅路径） | 写读同一文件 | `code/houseviz/server.py:40` 与 `code/video/server.py:812` 同为 `data/state/mood_events.jsonl`；文件实际有 3 条新记录 |
| A#11 | 笔记写到真实数据根 | `code/video/server.py:403` → `data/state/her_notes.jsonl`；文件 2 条 / 536B / 22:26 |
| A#12 | 对话口径模块 import 成功 | `:55` 指 `code/dialogue`；实跑 `import channel_spec` → 打印 `CHANNELS, DEFAULT, PLATFORM_MAP, detect_channel, limits, overlay` |
| A#23 | tick failed 不再发生 | `grep -c 'tick failed'` 仍 967（全是历史，日志无时标无法细分）；当前尾部只有 11 条启动横幅；`data/state/house-state.json` 22:31 更新；`curl :8007/api/house` → **200** |
| A#22（部分） | 活链路只走 DSH 代理 | `resolve()` 实测 `api_base=http://127.0.0.1:51049/__lysmor-companion/llm/v1`，回环；`runtime/dsh_llm.py:55-71` 对非回环/非代理路径直接抛错 |

**已核对但不成立（避免误伤）**

| 说法 | 结论 | 证据 |
|---|---|---|
| `ops_events.jsonl` 也只写不读 | **不成立**，有读取方 | `code/hub/server.py:522-540` 的 `/api/ops` 读最近 4000 行按天聚合；文件 97 行 / 17067B 在长 |
| `her_notes.jsonl` 只写不读 | **不成立** | `video/server.py:3535-3571` 提供 `/her-notes` 页面与 `GET/POST /api/her-notes` |
| `token_status.json` 无人读 | **不成立** | `code/lifeviz/server.py:22` 读取；且 `_balance_once` 会写「不适用」 |
| `house-state.json` 无人读 | **不成立** | `mood_prompt_core.py:345` 读 `data/state/house-state.json` |
| 记忆库没有任何读方 | **不成立**（问题是写方） | `video/server.py:1275/1303/1411` 三处 `mode=ro` 读；`memory_recall.HybridMemoryProvider` FTS5 读 |
| `daily_count` 在 push 文件缺失时会崩 | **不成立** | `proactive_state.py:39-40` 先 `os.path.exists` 后返回 0 |
| `_balance_loop` 线程会因 KeyError 死掉 | **不成立** | `_balance_once` 已不再出网；外层 `except` + `LOG.debug`（`:569-572`），线程不死 |
| `rhythm.py:72` 是第二个 `life_state` 写手 | **不成立** | 它写的是自己的 `HOME/state.json`（`rhythm.py:46`），与 `life_state.json` 无关 |
| `nightly_brain` 还在直连外部 LLM | **不成立** | 它走 `brain._llm` → `dsh_llm.endpoint()`（`companion_brain.py:265-293`）；`OLLAMA` 常量已成死常量 |

## 8. ③ 必须由人类拍板的口径问题（≤5）

| # | 问题 | 为什么工程不能自己定 | 选项 |
|---|---|---|---|
| Q1 | **饥饿/口渴/疲惫是否允许驱动「向她人索要」？** 现码明确禁止（`CHAT_INTENTS` 只放 `continue_topic/seek_connection`），但副作用是：她饿到 1.0 也只能自言自语或沉默 | 这是产品/伦理口径，不是 bug；research-c 的结论（Replika n=582 把 role-taking 列为伤害机制）支持维持禁止，但需要你确认这就是要的行为 | a) 保持禁止（推荐） b) 允许暗示不说破 c) 允许直接说 |
| Q2 | **`hunger/thirst/energy` 的合法写手是谁？** `docs/state-ownership.md:11` 说 owner 是 `metabolism_budget.step()`（未接线），而现在的实际写手是 `life_tick`——两份契约冲突 | 决定 R1 是「接 metabolism」还是「把 life_tick 登记为 owner 并改文档」；选错就会出现第二写手 | a) 接 metabolism_budget 为唯一 owner（改动大、语义正） b) 承认 life_tick 为 owner 并重写文档（改动小、先跑起来） |
| Q3 | **长期记忆谁写？** `livingmemory.db` 现在只读，待写队列无消费者，`nightly_brain` 路径还不一致 | 决定 R7 的架构：鱼脑直写、插件代写、还是离线工具；也决定 `pending_memories.json` 是继续存在还是删掉 | a) 鱼脑直写 b) 插件代写 c) 保留离线工具但修路径+加调度 d) 明确不做（接受记忆不增长） |
| Q4 | **outcome 闭环是否在生产开启？** 默认 0 是「不静默改用户生理状态」的安全默认，但关着就等于没有反馈学习 | 开启后她的情绪会因「你回没回」而真实变化，这是产品体验与安全默认之间的取舍 | a) 开启并接 backoff b) 只记录不应用（ENABLED=1, APPLY=0） c) 保持关闭并删掉死代码 |
| Q5 | **提醒能力怎么办？** `vendor/fish_remind_core.py` / `fish_clean.py` 整体缺失，现在「提醒我」会静默降级成普通闲聊 | 是「随包分发参考实现」还是「重写」还是「砍掉并在回复里明说做不到」，涉及对外承诺 | a) 随包分发 b) 重写解析器 c) 砍掉并把「提醒我」改成明确说明 |

## 9. 未验证项（不当作结论）

- **插件投递（第 ⑥ 段）未验证**：`dsh-plugin/` 不在本次范围。`/api/push` 已可用但恒空，因此「插件能不能把消息送进会话」本轮无法判断（也不该在没有数据时判断）。
- **现役 fish 进程环境变量未直读**：判断其数据根为 `data/` 的依据是 `/api/proactive-status.last_tick_at` 与 `data/lifekernel/state/standalone_proactive.json` 同值、且 `data/lifekernel/state/life_state.json` 在更新；属强旁证，非 env 直读。
- **967 条 `tick failed` 与 91 条 `[日记] loop 异常` 的发生时长无法界定**：`.logs/houseviz.log` 与 `.logs/video.log` 都没有时间戳，只能按行序判断「在修复之前」。
- **`.logs/video.log` 首行是 `Python was not found…`**（Store 别名占位），说明历史上曾用错误解释器启动过；当前 8003 在监听、日记能写，但那段历史无法还原。
- **`data/_archive/runtime_persona_20261214/`** 是 12-14 迁移快照，未纳入本轮判定（不参与任何读路径）。

## 10. 复现脚本（只读）

```text
# 1) 主动性为什么不可能发生（一条命令复算）
py -3 -c "import sys,time;sys.path[:0]=['runtime/fish_runtime/lifekernel','runtime/fish_runtime'];import initiative_bridge as b;from lifekernel import initiative_chat_policy as p;r=b.read_decision();print(r['chosen_intent'],r['appraisal']);print(p.decide(r,now=time.time(),daily_count=0))"

# 2) 生理值只增不减 / 队列从未产出
py -3 -c "import json;d=json.load(open('data/lifekernel/state/life_state.json',encoding='utf-8-sig'));print({k:d.get(k) for k in ('hunger','thirst','energy','last_meal','last_drink','last_fridge_eat_at','last_water_dispenser_at')})"
curl -s http://127.0.0.1:8791/api/proactive-status; curl -s http://127.0.0.1:8791/api/push

# 3) 只写不读的资产（找读取方）
grep -rn 'mood_events' --include=*.py runtime code
grep -rn 'read_new' --include=*.py runtime code
find . -name push_queue.jsonl -o -name life_health.json -o -name initiative_decisions.jsonl -o -name pending_memories.json

# 4) 测试资产倒挂
grep -rln 'life_tick' tests/ || echo NONE
grep -rn 'allowed_actions' tests/test_initiative_bridge.py
```

## 11. 方法与覆盖（可复现）

```text
入口与常量：cat -n runtime/fish_runtime/lifekernel/{life_tick,initiative_engine,initiative_chat_policy,initiative_bridge,proactive_state,outcome_tracker,kernel_event_queue,standalone_webchat,standalone_llm}.py
资产矩阵：find data -type f + stat mtime/size；对每个 jsonl 逐个 grep 读方（排除 docs/.agent-teams/evidence/bak）
路径对账：grep -rn 'video_recent|qq_recent|pending_memories|mood_events|her_notes|dsh_turns|life_health' --include=*.py runtime code
外部 LLM：grep -rn 'api.deepseek.com|api_key|api_base|openai|anthropic' --include=*.py code runtime configure.py（区分注释/定义/真实调用）
外部服务：Get-ScheduledTask（pwsh）+ 只读 GET curl；未重启、未 kill、未写任何状态文件
动态复算：import initiative_engine / initiative_bridge / initiative_chat_policy，用真实 life_state + 真实 sqlite（mode=ro）复算；反事实只在内存里改字典
```

---

**边界提醒**：本报告只做 Python 侧取证。她的主动性真正「说出口」还差插件投递那一段（G2），不在本次范围；本文所有「她不会主动说话」的结论，指的是**鱼脑侧连 push 队列都不会产生一条数据**——这是投递之前的第一道门，先修这里才有意义。
