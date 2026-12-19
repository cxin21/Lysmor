# G 批（batch3）独立复验报告 — 2026-12-16 08:00–08:35 改动
> **文档状态：historical（历史证据，非当前规范）** · 当前有效设计见 [DESIGN-INDEX.md](DESIGN-INDEX.md)

- 验证者：独立验证者（蓝军，只做取证复验，不写实现）
- 工作目录：D:\DSH-PLUGIN\Lysmor
- 复验时间：2026-12-16 08:31–08:48（Asia/Shanghai）
- 环境：py -3（Python 3.11）、Node v22.23.4、Windows + MSYS bash
- 作业契约：仓库内不存在 .pua/ 或 skills/**/SKILL.md，按派单兜底契约执行——任何「通过」必须有可复现命令输出、文件回读或日志证据；不确定写 UNVERIFIED；不编造。
- 纪律：未执行 git reset/checkout/clean，122 项未提交改动保持原样；变异负控只在临时拷贝上做，真仓源码逐字未改（§1.3 回读）。

## 0. 结论总表

| # | 项 | 判定 | 一句话依据 |
| --- | --- | --- | --- |
| 1 | 插件 E-01 理智模式 volatile 可达性 | VERIFIED | 早退仅看 !st.bound；st.rational 专用分支注入 RATIONAL_PROMPT；61/61；两条变异负控都真红 |
| 2 | E-06 / E-08 / E-13 / E-14 / E-19 | VERIFIED | 五条都落在代码里，逐条给位置与摘录，无「只有注释」项 |
| 3 | D-06 memory_consolidate | VERIFIED | 无 INSERT OR IGNORE；游标只在 out[ok] 时写；17/17 OK |
| 4 | D-08 看门狗 | VERIFIED | _health_watchdog 是独立 daemon 线程；120s 无心跳判定行为验证通过；现役 health/system-alert 正常 |
| 5 | F-01 / F-05 PAD + irritability + 提示词同源 | PARTIAL | 清单五项取证全过，但提示词 PAD 行的「唤醒/掌控」不来自 state.pad |
| 6 | F-09 睡眠状态机 | VERIFIED | 醒 8h 掉 0.1；睡 8h 回满 1.0；_auto_sleep 在循环内调用并写 runtime_events；asleep 被主动性策略拒绝 |
| 7 | D-09 提醒解析器 | VERIFIED | 4 条输入与预期完全一致；reminder_skip 有关键词守卫 |
| 8 | D-10 内核队列消费 | VERIFIED | 有 kind=kernel_queue 记录；游标 offset 4793 == 队列文件 4793 字节 |
| 9 | D-11 决策审计 | VERIFIED | initiative_decisions.jsonl 有 chosen/allow/reason；代码仅键变化时写 |
| 10 | D-12 memory_correct | VERIFIED | 临时库副本：旧条 archived + archived_reason=memory_correct，新条 replaces=旧 doc_id |
| 11 | D-24 undefined 目录 | VERIFIED | 两个目录都不存在 |
| 12 | 现役回归（9 端口 + 3 接口） | VERIFIED | 9 端口全 LISTENING；除 8010 根 404（预期）外根均 200；三个 API 均 200 |

新发现问题 7 条，含 1 条交付风险（本批核心文件全部未纳入 git），见 §13。

## 1. 插件 E-01 理智模式 volatile 可达性 — VERIFIED

### 1.1 代码回读（dsh-plugin/lysmor-companion/src/index.js）

    230|      ctx.on?.('agent/pre-step', async (payload, next) => {
    231|        const decision = await next()
    233|        if (!decision || decision.kind !== 'enter') return decision
    241|        const store = getStore()
    242|        const st = store[sid] || {}
    243|        if (!st.bound) return decision           <-- 早退条件只看 bound，没有 st.rational
    244|        const lastUser = lastUserTextOf(decision.messages)
    246|        const appendVolatile = (text) => {
    249|          if (text.length > 1500) text = text.slice(0, 1500) + '…（状态摘要过长已截断）'
    250|          const hash = textFingerprint(text)
    252|          const prev = volatileState.get(sid)
    254|          if (prev && prev.hash === hash) return decision      <-- E-03 跨轮去重
    269|        if (st.rational) {
    272|          const rt = buildVolatileText(sid, store, cache, { prefixMode: sectionMode.get(sid) || null })
    273|          return rt ? appendVolatile(rt) : decision             <-- 注入路径

src/section.js:124-137 的 buildVolatileText 在 st.rational 时返回 RATIONAL_PROMPT 加一行说明（非空），所以 rt 恒为真、必然走 appendVolatile。结论：理智模式不是死分支。

### 1.2 构建 + 全量测试

    $ cd dsh-plugin/lysmor-companion && node build.mjs && node --test tests/
    built lib/
    ok 57 - R4 volatile 分流：未绑定零注入；理智模式只带规范不带状态；已绑定带此刻与召回
    ok 59 - E-01 补偿：前缀建立时未绑定（中途绑定/重启）→ volatile 补身份锚
    ok 60 - E-01 补偿：前缀是理智模式、本轮已关 → volatile 显式更正，恢复人格表达
    ok 61 - E-01 补偿：前缀与本轮一致（已绑定理智关闭、前缀已含人格卡）→ 不补身份锚（每轮省 token）
    1..61
    # tests 61
    # pass 61
    # fail 0

单独跑 runtime-apply.test.mjs：ok 4（E-01）、ok 5（E-03），1..5 全过。

### 1.3 独立变异负控（临时拷贝，真仓未改）

    cp -r dsh-plugin/lysmor-companion /tmp/lysmor-mut/m1    # 早退改回 if (!st.bound || st.rational) return decision
    cp -r dsh-plugin/lysmor-companion /tmp/lysmor-mut/m2    # if (prev && prev.hash === hash) 改成 if (false)
    node --test tests/runtime-apply.test.mjs

| 变异 | 实测结果 |
| --- | --- |
| m1 恢复「理智模式早退」 | not ok 4 - E-01；not ok 5 - E-03；# pass 3 / # fail 2；E-01 断言原文 error: '理智模式必须注入一条 volatile（此前 pre-step 直接早退 → 0 注入）' |
| m2 关闭跨轮去重 | not ok 5 - E-03；# pass 4 / # fail 1 |

两条负控都真红 ⇒ 用例对被测行为有承重，不是源码正则假绿。真仓回读证明未被改动：

    $ grep -n 'if (!st.bound) return decision' src/index.js lib/index.js
    src/index.js:243:        if (!st.bound) return decision
    lib/index.js:243:        if (!st.bound) return decision

## 2. E-06 / E-08 / E-13 / E-14 / E-19 — VERIFIED（五条都落到了代码）

| 编号 | 位置 | 实际实现摘录 | 只有注释？ |
| --- | --- | --- | --- |
| E-06 lastUserTextOf 跳过主动投递 | src/index.js:208-220；投递侧 1915 | const src = (m.source && m.source.kind) || '' ；if (src === 'plugin:dsh-lysmor-companion/volatile' \|\| src === 'plugin:dsh-lysmor-companion') continue；主动投递消息确实构造为 source: { kind: 'plugin:dsh-lysmor-companion' } | 否 |
| E-08 游标三态 | src/index.js:48-70；消费侧 1857-1863 | catch 分支按 e.code === 'ENOENT' 返回 missing，否则 corrupt；JSON 坏或 cursor 非法值返回 corrupt；消费侧 if (cursorInit.status === 'corrupt') { safeLog warn; cursor = 0 } | 否 |
| E-13 push 缺省不回放 | src/index.js:465-489 | if (!Number.isFinite(Number(raw)) \|\| since <= 0) { const r0 = await pushSince(b,t,0); const last = Number(r0 && r0.last) \|\| 0; return '（已初始化：当前最大 seq=…，未回放历史…）' }，只读 last、不返回 items | 否 |
| E-14 health 失败返回红 | src/index.js:446-457 | 首个分支 return '红：桥不可达或模式不符（…）'；正常路径按 triState green/yellow/red 返回，全程不抛 | 否 |
| E-19 写盘/轮次失败留痕 | src/index.js:95-108（saveStore）、330-336（recordTurn） | saveStore catch → safeLogRef && safeLogRef('warn', '[lysmor] 会话状态写盘失败：…')（safeLogRef = safeLog 于 165 赋值）；recordTurn catch → cache.fishSyncError = 'recordTurn: …' + safeLog('warn', '[lysmor] 轮次写回鱼脑失败：…') | 否 |

补充：E-19 的口径是「有日志」，不是「告知用户」——绑定/理智开关写盘失败只进日志通道，UI 仍返回成功。与派单口径一致，但用户侧无感知，属已知取舍。

覆盖缺口：插件测试只有 E-01 / E-03 有专项用例（grep 只命中 runtime-apply 与 section 两文件的 E-01/E-03）；E-06/E-08/E-13/E-14/E-19 目前是「源码实现 + 人工回读」，无回归测试（见 §13 问题 6）。

## 3. Python D-06 memory_consolidate — VERIFIED

INSERT OR IGNORE 只出现在两处注释/文档（第 13 行、第 32 行），实现改成「先查重再插入」：

    36|    exists = con.execute("SELECT 1 FROM documents WHERE doc_id = ? LIMIT 1", (doc_id,)).fetchone()
    37|    if exists:
    38|        return False
    39|    con.execute("INSERT INTO documents (doc_id, text, metadata, created_at) VALUES (?,?,?,?)", …)

游标只在成功提交后推进：

    184|        if out.get("ok"):
    186|                os.makedirs(os.path.dirname(cursor_path), exist_ok=True)
    187|                with open(cursor_path, "w", encoding="utf-8") as f:
    188|                    json.dump({"line": int(start), "at": time.time()}, f)

    $ py -3 -m unittest tests.test_life_tick_closure -v
    ----------------------------------------------------------------------
    Ran 17 tests in 0.086s
    OK

其中包含 MemoryConsolidateTests.test_failed_insert_keeps_queue、test_failure_does_not_advance_dsh_cursor、MemoryCorrectTests 三条、ValenceSignTests.test_negative_valence_survives_integration。

## 4. D-08 看门狗 — VERIFIED（独立线程，不是寄生在循环里）

    880| _HEALTH = {"at": 0.0, "status": None, "loop_fails": 0, "loop_beat": 0.0}
    1097|     beat = float(_HEALTH.get("loop_beat") or 0.0)
    1098|     if beat > 0 and float(now) - beat > 120.0:
    1099|         reasons.append("主动性循环 %.0f 秒无心跳" % (float(now) - beat))
    1107| def _health_watchdog():
    1108|     """独立线程：即使主动性循环卡死，也能把健康灯点亮（D-08 蓝军反证）。"""
    1109|     while True:
    1111|             _life_health_check(time.time())
    1114|         time.sleep(30)
    1128|         threading.Thread(target=_health_watchdog, daemon=True).start()   <-- 在线程启动处起，不在 while 里
    1137|             _HEALTH["loop_beat"] = now                                   <-- 循环只负责写心跳

行为验证（临时数据根 import 后改模块路径，绝不动现役状态）：

    beat 200s old -> {"at": 1797381418.85, "status": "degraded", "reasons": ["主动性循环 200 秒无心跳"]}
    beat 10s old  -> {"at": 1797381418.85, "status": "ok", "reasons": []}
    loop_fails=3  -> {"at": 1797381418.86, "status": "degraded", "reasons": ["主动性循环连续失败 3 次"]}
    loop starts watchdog thread: True ; watchdog 自带 while True: True ; loop sets loop_beat: True

现役取证：

    $ ls -la data/lifekernel/out/life_health.json
    2026-12-16 08:35:10  {"at": 1797381310.04, "status": "ok", "reasons": []}
    （sleep 65 后）
    2026-12-16 08:36:10  {"at": 1797381370.04, "status": "ok", "reasons": []}    <-- 每 60s 重写，线程活着

    $ curl -s http://127.0.0.1:8791/api/system-alert
    {"active": false, "at": 0, "status": "ok", "text": ""}

限制（如实）：_life_health_check 由「循环」与「看门狗」共用同一个 60s 节流器，所以单看文件刷新频率无法区分是谁写的；独立性结论来自代码（daemon 线程 + 自己的 while True）+ 隔离行为验证，不是来自现役时序。另外看门狗与循环同进程，进程整体死亡时看门狗一起消失（外部探活要靠 lysmor_health 或端口）。

## 5. F-01 / F-05 PAD + irritability + 提示词同源 — PARTIAL

### 5.1 通过的部分

    life_tick.py
    114|     asleep = bool(state.get("asleep"))
    121|     if asleep:  out["energy"] = _clamp(_num(state.get("energy")) + SLEEP_RECOVER_PER_HOUR * hours)
    158|     # 易烦（irritability）：事件能加，之后按 15 分钟半衰期回落
    161|     irr_prev = _clamp(_num(state.get("irritability")))
    164|     out["irritability"] = round(irr, 4)
    168|     out["pad"] = derive_pad(out)          <-- F-01 把 PAD 派生进状态

独立复算（直接调 derive_pad / integrate，不看实现自述）：

| 构造 state | derive_pad 结果 |
| --- | --- |
| 开心 valence=0.8 / energy=0.8 / 肾上腺 0.2 / 皮质醇 0.1 | pleasure 0.8, arousal 0.515, dominance 0.85 |
| 低落 valence=-0.6 / energy=0.25 / 肾上腺 0.1 / 皮质醇 0.5 | pleasure -0.6, arousal 0.2425, dominance 0.06 |
| 受惊 valence=-0.3 / energy=0.9 / 肾上腺 0.9 / 皮质醇 0.8 | pleasure -0.3, arousal 0.885, dominance 0.22 |

方向全部合理：开心高愉悦高掌控、低落三项俱低、受惊高唤醒低掌控。integrate 后同向（0.7944 / 0.5149 / 0.8477 等）。

irritability：{"irritability":0.8, "anger":0, "resentment":0, "last_update": now-900} → 0.4（900s 半衰期，精确 0.5 倍）；带 anger=0.2 / resentment=0.1 → 0.49（衰减后加 0.35*0.2 + 0.20*0.1 = 0.09，与公式一致）。

mood_prompt_core.py 五个字段优先读 state（_derived，458-604 行）：explicit_lonely / explicit_cling / explicit_valence / explicit_irritability / explicit_energy 逐个覆盖激素公式值。行为验证（临时 state 文件跑 standalone_prompt.build_prompt）：

    happy_state | PAD：愉悦 +0.80 / 唤醒 0.90 / 掌控 +0.46；标签：安心、幸福、满足
                你现在的感觉：心情很好，很精神、坐不住，比较自在，很软，还好。
    low_state   | PAD：愉悦 -0.70 / 唤醒 0.15 / 掌控 +0.46；标签：安心、幸福、满足
                你现在的感觉：有点低落、想被哄，懒懒的、有点困，特别黏爸爸，有点炸毛、嘴硬，很想爸爸。
    live_state  | PAD：愉悦 +0.04 / 唤醒 0.35 / 掌控 +0.46
                你现在的感觉：还算平静，懒懒的、有点困，有点想黏着，很软，有点想他。

五个字段确实随 state 走（低落态的语气/标签明显变化）。现役 8005 /api/state 确有 pad：

    $ curl -s http://127.0.0.1:8005/api/state   （读字段）
    pad: {'pleasure': 0.045, 'arousal': 0.225, 'dominance': 0.4218}
    energy: 0.349  valence: 0.045  irritability: 0.0  loneliness: 0.381  clinginess: 0.409  asleep: False

code/lifeviz/server.py:330  "pad": mood.get("pad") if isinstance(mood.get("pad"), dict) else None。

src/life.js:69-73 有 PAD 行，实际渲染验证（node 调 lib/life.js 的 renderLifeDigest）：

    饥饿 0.287；精力 0.349；情绪效价 0.045；心情基底 PAD（-1..1）pleasure 0.045 / arousal 0.225 / dominance 0.422
    无 pad 时不输出该行；端点不可读时输出「生命状态暂不可读（ECONNREFUSED）」

### 5.2 未达成：「提示词 PAD 行」并不读 state.pad

mood_prompt_core.py 全文没有任何一处读 state["pad"]（grep pad 零命中）。提示词那行是：

    1270|  f"PAD：愉悦 {valence:+.2f} / 唤醒 {energy:.2f} / 掌控 {dominance:+.2f}；"

即：「唤醒」填的是 energy（不是 pad.arousal），「掌控」用激素公式 0.5+0.35*(dopamine-0.5)-0.3*(cortisol-0.2)+0.2*(serotonin-0.65) 现算（不是 pad.dominance）。三个合成 state 的「掌控」全是 +0.46 就是铁证：改 valence/energy 完全不影响它。

现役数值对照：

| 维度 | state.pad（面板/摘要） | 提示词 PAD 行 | 结论 |
| --- | --- | --- | --- |
| 愉悦 pleasure | 0.045 | +0.04 | 同源（state.valence） |
| 唤醒 arousal | 0.225 | 0.35 | 不同源（提示词用 energy） |
| 掌控 dominance | 0.4218 | +0.46 | 不同源（提示词用激素公式） |

所以 F-01「PAD 由内核派生、面板/语气读同一份」在面板与 life.js 摘要上成立，在提示词 PAD 行只成立 1/3。判定 PARTIAL（派单清单里的五项取证本身都通过）。

## 6. F-09 睡眠状态机 — VERIFIED

    41| SLEEP_ENERGY_FACTOR = 0.60
    43| SLEEP_RECOVER_PER_HOUR = 0.115
    121|     if asleep: out["energy"] = _clamp(_num(state.get("energy")) + SLEEP_RECOVER_PER_HOUR * hours)
    123|     else:       out["energy"] = _clamp(_num(state.get("energy")) - ENERGY_PER_HOUR * hours * energy_k)

_auto_sleep（standalone_webchat.py:893）规则：energy <= 0.15 睡、>= 0.85 醒；翻转时走 life_tick.integrate + persist + _rlog("sleep", …)。调用点在 1139，位于 _proactive_loop 的 while True 内、_life_state_tick 之后。

独立复算：

    awake  8h from energy=0.20 -> 0.1      （0.0125/h * 8 = 0.10）
    asleep 8h from energy=0.10 -> 1.0      （0.115/h * 8 = 0.92，裁剪到 1.0）
    asleep 8h from energy=0.30 -> 1.0
    awake  8h from energy=0.60 -> 0.5

_auto_sleep 行为（临时 state，energy=0.10）：

    _auto_sleep return= True  asleep_after= True  sleep_changed_at set= True
    sleep events= [{"t": 1797381246.851, "kind": "sleep", "asleep": true, "energy": 0.1}]   <-- 已写 runtime_events
    再构造 energy=0.86 / asleep=True -> return False，asleep_after=False（醒来分支生效）

asleep 拒绝主动性（initiative_chat_policy.py:65-66）：

    asleep -> {"allow": false, "reason": "asleep", "intent": null}
    awake  -> {"allow": true,  "reason": "state_driven", "intent": "seek_connection"}
    awake but quiet(23:00) -> {"allow": false, "reason": "quiet_hours"}

链路完整：initiative_engine.compute_drives:210 把 bool(state.get("asleep")) 带进 record，policy 对 record.drives.asleep 直接拒绝。

## 7. D-09 提醒解析器 — VERIFIED

_clean_reminder_action(120) / _parse_reminder_builtin(131) / 回落(174-180，vendor 缺失即用内置)。实测 module._parse_reminder is _parse_reminder_builtin → True（lifekernel/vendor/ 目录不存在）。

    （左侧为 unicode_escape 还原后的内容）
    提醒我 10 分钟后喝水     -> action= 喝水        due= 2026-12-16T08:44:06
    我 10 分钟后开会         -> None               （关键词守卫拦住）
    明天 8 点叫我起床        -> action= 起床        due= 2026-12-17T08:00:00
    18:30 提醒我下楼取快递   -> action= 下楼取快递  due= 2026-12-16T18:30:00

原始输出对应：\u559d\u6c34 / None / \u8d77\u5e8a / \u4e0b\u697c\u53d6\u5feb\u9012，与预期逐字一致。

_add_reminder 解析失败只在含关键词时记 reminder_skip：

    1336|            _rlog("reminder_skip", text=str(text)[:60])
    （外层 if _re.search(r"提醒|叫我|喊我|记一下|别忘了", str(text or "")))

    add_reminder 提醒我待会儿再说 -> None
    add_reminder 今天天气不错     -> None
    reminder_skip records= [{"kind": "reminder_skip", "text": "提醒我待会儿再说"}]   <-- 只有关键词那条留痕

## 8. D-10 内核队列消费 — VERIFIED

_consume_kernel_queue(925) 在循环内调用(1141)；语义：每次最多应用 3 条 → integrate → valence +0.01*applied、oxytocin +0.02*applied → _rlog("kernel_queue", …)；应用异常时 return，游标不推进。

    $ cat data/logs/runtime_events.jsonl
    {"t": 1797380247.289, "kind": "kernel_queue", "applied": 3, "read": 35}
    {"t": 1797380395.495, "kind": "reminder_skip", …}
    {"t": 1797380403.644, "kind": "reminder_skip", …}
    {"t": 1797380427.943, "kind": "kernel_queue", "applied": 2, "read": 2}

    $ cat data/state/kernel_queue_cursor.json
    {"offset": 4793, "at": 1797381250.150411}
    $ ls -la data/lifekernel/out/mood_event_queue.jsonl
    4793 bytes, 37 lines, mtime 2026-12-16 08:20

offset 4793 == 文件字节数 4793 ⇒ 已消费到队尾，数值合理。注意两条 kernel_queue 记录（08:17:27 / 08:20:27）早于现役进程启动（08:21:09），且队列此后无新追加（mtime 08:20），所以新进程暂时没有新记录——不能据此判「消费线程没跑」，但也就没有「新进程确实消费过」的正面证据。

## 9. D-11 决策审计 — VERIFIED

_engine_proactive_decision(662) 仅在决策键变化时写一条：

    671|   chosen = (rec.get("chosen_intent") or {})
    672|   key = (str(chosen.get("intent_kind") or ""), bool(pol.get("allow")), str(pol.get("reason") or ""))
    673|   if key != _DECISION_LAST["key"]:
    674|       _DECISION_LAST["key"] = key
    675|       _ie.append_decision({"at": …, "chosen": key[0], "allow": key[1], "reason": key[2], …})

    data/logs/initiative_decisions.jsonl（换算本地时间）
    08:15:41  seek_connection  allow=false  quiet_hours
    08:17:27  seek_connection  allow=false  quiet_hours
    08:18:57  seek_connection  allow=false  quiet_hours
    08:21:10  seek_connection  allow=false  quiet_hours
    08:23:40  (空)             allow=false  quiet_hours
    08:30:10  (空)             allow=false  user_just_spoke

chosen/allow/reason 三要素齐全；跨 15 分钟只有 6 条（循环 30s 一轮，约 30 轮），证明是「变化才写」而不是每轮刷屏。

## 10. D-12 memory_correct — VERIFIED

runtime/fish_runtime/tools/memory_correct.py：apply_fix 把旧行 metadata 改为 status=archived + archived_reason=memory_correct + archived_at，再插入 new_doc_id = fix-<id>-<ts>，metadata 为 source=memory_correct / importance=0.8 / status=active / replaces=<旧 doc_id> / why=…。code/video/server.py:618 的 MEMFIX_TOOL 指向该文件（此前指向不存在的 <data>/tools/memory_correct.py）。

临时库副本（cp data/livingmemory/livingmemory.db .tmp-verify/memfix/lm.db，真库未动）：

    $ py -3 runtime/fish_runtime/tools/memory_correct.py --find 今天 --json --db .tmp-verify/memfix/lm.db
    {"ok": true, "items": [id 10, 8, 4, 3 …]}

    $ … --apply --id 3 --text "今天有点累（更正：是昨晚没睡好，不是工作累）" --why "本人更正" --json
    {"ok": true, "old_id": 3, "new_id": "fix-3-1797381312", "old_text": "我：今天有点累"}

    回读：
    OLD id 3 doc_id chat-11-17167514
    OLD meta {… "status": "archived", "archived_reason": "memory_correct", "archived_at": "2026-12-16 08:35:12"}
    NEW id 20 doc_id fix-3-1797381312 text 今天有点累（更正：…）
    NEW meta {"source": "memory_correct", "importance": 0.8, "status": "active", "replaces": "chat-11-17167514", …}

    $ … --find 今天（归档后）
    ids now: [20, 10, 8, 4]        <-- 旧 id 3 已被排除

负控：空文本 → {"ok": false, "error": "新内容为空"} exit=1；不存在 id → {"ok": false, "error": "没有第 99999 条记忆"} exit=1。

tests.test_life_tick_closure 的 MemoryCorrectTests 三条全 ok（test_find_and_apply_archives_old_and_adds_new / test_apply_rejects_empty_text_and_missing_id / test_video_path_points_to_existing_tool）。

## 11. D-24 undefined 目录 — VERIFIED

    $ ls -d undefined undefinedtemplysmor_r9_root
    ls: cannot access 'undefined': No such file or directory
    ls: cannot access 'undefinedtemplysmor_r9_root': No such file or directory
    $ find . -maxdepth 1 -iname 'undefined*'
    （无输出）

## 12. 现役回归（9 端口 + 3 接口）— VERIFIED

    port 8002 / -> 200      port 8006 / -> 200      port 8791 / -> 200
    port 8003 / -> 200      port 8007 / -> 200
    port 8005 / -> 200      port 8009 / -> 200
    port 8010 / -> 404   （预期，根不提供页面）
    port 9455 / -> 200

    netstat -ano | grep LISTENING：8002 8003 8005 8006 8007 8009 8010 9455 8791 全部存在

    8791 /api/system-alert     -> 200  {"active": false, "at": 0, "status": "ok", "text": ""}
    8791 /api/proactive-status -> 200  {"ok": true, "live": true, "last_tick_at": 1797381250.148, "threshold_secs": 90.0, "proactive_disabled": false}
    8791 /api/push             -> 200  {"items": [], "last": 0}
    8005 /api/state            -> 200  （含 pad / energy / valence / irritability / loneliness / clinginess）
    8010 /api/state            -> 404

说明：/api/push 返回空是「现役从未产生过推送」——data/webchat/push_queue.jsonl 根本不存在（find 全仓零命中），所以只能验证空态与游标语义，无法验证 at-least-once 的真实投递。

## 13. 新发现的问题（不在派单清单里）

### 13.1 [HIGH · 交付风险] 本批核心文件全部未提交（其中 6 个根本未跟踪）

    $ git status --porcelain | wc -l
    122
    $ git status --porcelain -- <批内文件>
     M dsh-plugin/lysmor-companion/lib/index.js
    ?? dsh-plugin/lysmor-companion/src/life.js
    ?? dsh-plugin/lysmor-companion/src/section.js
    ?? runtime/fish_runtime/lifekernel/life_tick.py
    ?? runtime/fish_runtime/lifekernel/memory_consolidate.py
    ?? runtime/fish_runtime/tools/memory_correct.py
    ?? tests/test_life_tick_closure.py
    $ git log --oneline -5
    28c73ec docs(dsh-plugin) feature parity table F-001..F-018 (QA-004 prefill)
    44a4af7 fix(fish) degrade-contract loop hardening: reminder item/loop, push seq line, reminder parse, drives n() (m04167 audit)
    …

新版用户可见行为的模块（life_tick、memory_consolidate、memory_correct）和对应测试、插件两个 src 文件都还是未跟踪状态；standalone_webchat.py 等只有工作区改动。风险：任何 git clean/切分支/打包都会丢；review 与回滚无基线；且现役进程已经在跑这些未跟踪代码。

### 13.2 [MEDIUM] 提示词 PAD 行不同源（详见 §5.2）

mood_prompt_core.py 不读 state.pad；「唤醒」= energy（现役 0.35 vs pad.arousal 0.225），「掌控」= 激素公式（现役提示词 +0.46 vs pad.dominance 0.4218）。面板与 life.js 摘要读的是另一份数值，两处对不上。

### 13.3 [LOW-MEDIUM] /api/push?since=0 服务端没有特判 0，队列非空时会返回全部历史 items

    standalone_webchat.py 1666-1682：
    if int(rec.get("seq") or 0) > since: items.append(rec)
    last = items[-1]["seq"] if items else since

插件侧（轮询 1934、工具 476）只读 last、忽略 items，所以 E-13 的用户可见行为成立；但服务端与「0/缺省 = 从当前最大 seq 初始化，不回放历史」的字面契约不一致——任何直接消费 items 的调用方都会回放。现役队列文件 data/webchat/push_queue.jsonl 不存在，`since=0` 返回 {"items": [], "last": 0}，无法现场演示这一分支。

### 13.4 [LOW] memory_consolidate.py 顶部文档仍写「本模块只 INSERT OR IGNORE」

第 13 行与第 32 行注释保留旧说法，实现已改为显式查重 + INSERT；文档与代码相反，容易误导后续维护。

### 13.5 [LOW] runtime_events.jsonl 残留旧进程写的 reminder_skip（无关键词文本）

    {"t": 1797380395.495, "kind": "reminder_skip", "text": "在吗，今天醒得早不早"}   08:19:55
    {"t": 1797380403.644, "kind": "reminder_skip", "text": "在吗，今天醒得早不早"}   08:20:03

该文本不含 提醒/叫我/喊我/记一下/别忘了 任一关键词，当前代码不会记录它；两行时间早于现役进程启动（08:21:09），HEAD 版无 reminder_skip，守卫是本批 diff 新增（git diff 可见）⇒ 来自本批中间版本进程。复验/面板统计若按累计读取会被误导，建议清掉或按时间戳切分。两条相隔 8 秒是同一文本的两条消息各过一次 _add_reminder，不是重复登记。

### 13.6 [LOW] 插件测试覆盖缺口：E-06/E-08/E-13/E-14/E-19 无回归用例

现有 61 条里只有 E-01/E-03 有专项断言（grep 命中 runtime-apply 与 section）。至少建议给 E-08（三态游标）与 E-13（缺省不回放）补纯函数级单测，防止回退。

### 13.7 [INFO] D-08 看门狗的边界

看门狗是同一进程内的 daemon 线程：能覆盖「循环卡死」，不能覆盖「进程死掉」（这时 8791 整体不可达，/api/system-alert 也访问不到，外部探活需靠端口或 lysmor_health）。另外 _life_health_check 被循环与看门狗共用同一 60s 节流，现役文件每 60s 重写只能证明「有线程在写」，不能区分来源。

## 14. 限制与未验证（UNVERIFIED 边界）

- /api/push 的真实 at-least-once 投递未能验证：data/webchat/push_queue.jsonl 现役不存在，只有空态响应（items 空、last 0）。
- 插件 E-06/E-08/E-13/E-14/E-19 未做运行时变异负控（只做了源码回读与独立探针；本轮未对 5 条逐一构造 lib 级负控）。
- D-08 没有做「活体停掉循环线程看 watchdog 是否继续写」的实验（避免动现役进程），独立性来自代码与隔离探针。
- 9 端口只验证了监听与根路径状态码，未做各服务业务接口的回归（派单只要求「状态」）；8010 根与 /api/state 均 404，符合派单说明。
- D-10 现役新进程（08:21:09 起）尚无新的 kernel_queue 消费日志（队列无新追加），只有旧进程的两条记录与游标到队尾的证据。

## 15. 证据索引（可直接复跑）

- 插件构建/测试：cd dsh-plugin/lysmor-companion && node build.mjs && node --test tests/
- 变异负控副本：/tmp/lysmor-mut/m1、/tmp/lysmor-mut/m2（node --test tests/runtime-apply.test.mjs）
- Python 探针 1（PAD/irritability/睡眠能量/提示词/提醒解析/_auto_sleep）：py -3 .tmp-verify/verify_probe1.py，输出存 .tmp-verify/probe1.out.txt
- Python 探针 2（120s 心跳、asleep 拒绝、线程结构）：py -3 .tmp-verify/verify_probe2.py，输出存 .tmp-verify/probe2.out.txt
- 插件 life.js 摘要探针：node .tmp-verify/life_probe.mjs
- D-12 临时库副本：.tmp-verify/memfix/lm.db（由 data/livingmemory/livingmemory.db 复制）
- 现役接口快照：.tmp-verify/live_8005_state.json、live_api_system-alert.json、live_api_proactive-status.json、live_api_push.json

（本报告写于 2026-12-16 08:48 Asia/Shanghai；所有命令均在 D:\DSH-PLUGIN\Lysmor 下执行。）
