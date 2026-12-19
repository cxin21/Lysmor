# verify-g-batch10 — 独立复验 2026-12-16 13:45–14:20 批次
> **文档状态：historical（历史证据，非当前规范）** · 当前有效设计见 [DESIGN-INDEX.md](DESIGN-INDEX.md)

- 复验人：verify-batch10（蓝军，只读取证；仅写本报告）
- 时间：2026-12-16 11:17–11:25（Asia/Shanghai）
- 工作目录：D:\DSH-PLUGIN\Lysmor
- 口径：不 git reset/checkout/clean，不 kill 8791/51049，不改 llm_config.json，不改源码
- 结论：4/4 项 VERIFIED；**无函数被误删、无重复定义残留**

| # | 项目 | 判定 | 关键证据 |
| --- | --- | --- | --- |
| 1 | 完整性（删重复块后） | VERIFIED | py_compile OK；2583 行；78 函数/65 常量 0 重复；15 目标函数全在且可导入；HEAD→现版 0 函数缺失，19 个改动函数的删行均有替代码 |
| 2 | F-02 评价器 v2 | VERIFIED | 公式与 §3.1.3 一致；八字段齐；四类输入实测；scold 有 irritability 无 sadness；0.20 截断生效；18/18 OK |
| 3 | 去重守卫 | VERIFIED | 5/5 OK；负控（内存注入重复 `_CHAT_PRAISE`）真实 FAIL：`[('_CHAT_PRAISE', [1361, 2585])]` |
| 4 | 回归 | VERIFIED | Python 221 tests OK；node 74/74；9 端口 LISTENING；3 接口 200；8005 /api/state 200；md5 已记 |

---

## 1. 完整性（最重要）

### 1.1 编译与规模
- `py -3 -m py_compile runtime/fish_runtime/lifekernel/standalone_webchat.py` → exit 0（COMPILE_OK）。
- 文件总行数：**2583**（`wc -l` 与 `len(splitlines())` 一致，UTF-8 121,702 字节，CRLF 2583 个）；派单写「约 2584」，实际 2583，在容差内（仅差 1 行）。
- 工作区副本与暂存区副本字节一致（md5 `a86a432923b1e9d332680850ad82ad25`，`git show :path | md5sum` 与磁盘一致）；先前的「不一致」只是文本模式换行转换假象。

### 1.2 AST 重复统计（模块级）
| 项 | 数量 | 重复 |
| --- | --- | --- |
| 模块级函数 def | 78 | **0** |
| 模块级类 | 1 (Handler) | 0 |
| 模块级赋值常量/名称 | 65 | **0** |
| 仅 `pass` 的函数 | 1（`Handler.log_message`，HTTP 覆写，合法） | — |

### 1.3 15 个目标函数存在且可导入
通过 `importlib` 实际加载模块（未启动服务），逐个 `getattr` 且 `callable` = True，**15/15 OK**：
`_appraise_chat, _log_chat_appraisal, _chat_appraisal, _apply_mood_events, _field_audit_update, _proactive_gate, _proactive_anchor, _proactive_anchor_hit, _question_quota_left, _engine_proactive_decision, _auto_sleep, _memory_consolidate, _consume_kernel_queue, _outcome_on_user, _outcome_expire`。

### 1.4 函数体是否被误删（HEAD → 现版，针对 `git diff --cached`）
方法：`git show HEAD:...` 与现版各自 AST 解析，比较函数名集合与各自完整 AST；再对 19 个改动函数做行级 diff，逐条核对删行。

- HEAD 53 个函数/方法 → 现版 86 个；**缺失函数 0**；新增 33 个。
- 34 个函数 AST 完全一致；19 个改动。
- 改动函数的删行逐条核对，全部是**有替代码的重写**（非误删）：
  - `_balance_once`（18→11 行）：D-04 说明后改为写 `{"applicable": false, "reason": "llm_via_dsh"}`、返回 None；`_balance_loop` 相应去掉低余额推送（注释解释了旧代码恒不可达）。
  - `_outcome_on_user`（2→15 行）：签名扩为 `(now, text=None)`；调用点 `do_POST` 改为 `_outcome_on_user(time.time(), text)`。
  - `_activity_context`：`[-6:]`→`[-12:]` 并加 24h 时效过滤（D-07 注释）。
  - `_proactive_context`：阈值 0.65→0.60 / 0.60→0.55（F-07 注释）。
  - `do_POST` 的 11 行删行是流式推送分支重写（`_save_turn`/`_sticker`/`_voice` 等由新结构承接）；`LAST_USER` 删除并在 `do_POST` 改用 `USER_CONTACT["at"]`（D-01 注释：旧值等于进程启动时刻）。
  - `_parse_reminder` 由「可能 None」改为 vendor 失败回退 `_parse_reminder_builtin`。
  - 其余为 `ROOT`→`DATA_ROOT` 路径重构、`_mk_server` 替换 `ThreadingHTTPServer`、`_reply/_stream_reply` 输出格式抽成 `OUTPUT_FORMAT` 常量等。
- 顶层赋值：HEAD 有而现版无的仅 `ARMED / BALANCE_THRESHOLD / LAST_USER`（均随上述重写移除/内联），非函数体丢失。
- 结论：**没有函数体被误删，也没有重复块残留**（重复检测 0）。

---

## 2. F-02 评价器 v2

### 2.1 读码比对 §3.1.3（`_appraise_chat` 行 1379–1453）
- `ΔP = 0.55 * relevance * congruence * importance * k`；正面 `k = 0.40 + 1.00*warmth`（0.78→1.18），负面 `k = 0.50 + 1.00*sensitivity`（0.86→1.36）——与公式一致。
- `ΔA = 0.30 * rel * |cong| * imp * (0.5 + unexpectedness) * (1 + 0.4*(1 - coping))`——含 unexpectedness 与 coping——一致。
- `ΔD = 0.25 * rel * imp * (2*coping - 1)`；负面且 `agency=='other'` 时 +0.10，`self` 时 −0.15；`norm<0` 再 −0.10——一致。
- 截断：`dP_raw` 保留原值；`|ΔP| ≤ 0.20`、`|ΔA| ≤ 0.25`、`|ΔD| ≤ 0.20`——实现存在且实测生效。
- 八字段返回：`relevance, congruence, importance, agency, coping, norm, unexpectedness, rumination` = 8/8 齐。
- **观察（非阻断）**：`agency = 'other' if kind == 'scold' else 'other'`——两个分支同值，`agency` 恒为 `'other'`，`self` 的 −0.15 分支当前不可达。若后续要覆盖「自责/羞耻」需真实分派 agency。

### 2.2 四类输入实测（默认 state，无 trait 覆盖）
| 输入 | kind | dP_raw | dP（截断后） | dA | dD |
| --- | --- | --- | --- | --- | --- |
| 夸奖「你真好，谢谢你」 | praise | 0.198000 | 0.198000 | 0.098112 | 0.020000 |
| 凶「你真讨厌，我很生气」 | scold | -0.264000 | **-0.200000** | 0.117734 | 0.124000 |
| 问句「你今天开心吗？」 | None | — | — | — | — |
| 无关话题「今天天气不错」 | None | — | — | — | — |

- trait 缩放（`trait_warmth=0.78, trait_sensitivity=0.86`）：praise dP_raw=**0.259600**→dP 0.200000；scold dP_raw=**-0.359040**→dP -0.200000。
- sensitivity 0 vs 1（scold dP_raw）：**-0.264000 vs -0.396000**（不同）；warmth 0 vs 1（praise dP_raw）：0.198000 vs 0.308000（不同）。
- 上限截断实证：dP_raw 0.2596→0.20，dP_raw -0.35904→-0.20，`|Δvalence| ≤ 0.20` 真截断。
- 「被怪走恼不走委屈」：scold deltas = `{"valence": -0.2, "adrenaline": 0.14, "irritability": 0.06, "cortisol": 0.0326}`（带 trait）→ **有 irritability，无 sadness**。
-  praises deltas = `{"valence": 0.198, "adrenaline": 0.14, "oxytocin": 0.03, "dopamine": 0.02}`。

### 2.3 单测
`py -3 -m unittest tests.test_emotion_single_source -v` → **Ran 18 tests, OK**（0 fail/0 error）。

---

## 3. 去重守卫

- `py -3 -m unittest tests.test_route_wiring -v` → **Ran 5 tests, OK**。
- 其中 `NoDuplicateModuleConstantsTests.test_no_duplicate_top_level_assignments` 即「模块级常量不得重复定义」，扫描 `ast.Assign` 顶层赋值。
- 负控（未动真文件）：运行时包装 `pathlib.Path.read_text`，仅对目标路径在内存中追加一行重复赋值 `_CHAT_PRAISE = ('dup',)`，再跑该测试：
  - 对照（不加）：PASS
  - 注入（加）：**FAIL** — `AssertionError: Lists differ: [('_CHAT_PRAISE', [1361, 2585])] != []`
  - 证明该守卫真能红。
- 补充：该测试只扫 `ast.Assign`，不扫重复 `def`；重复函数/类定义由本次 1.2 的独立 AST 检查确认为 0。

---

## 4. 回归

### 4.1 测试套
- `py -3 -m unittest discover -s tests` → **Ran 221 tests, OK**（0 failures、0 errors）。
- `cd dsh-plugin/lysmor-companion && node build.mjs` → 输出 `built lib/`；`node --test tests/` → **tests 74, pass 74, fail 0**。
- 构建未改动工作树：`src/*.js` 与 `lib/*.js` 逐字节相同（`cmp` SAME），且 mtime 未变（构建前后同值）。

### 4.2 9 端口（全部 LISTENING）
`8002, 8003, 8005, 8006, 8007, 8009, 8010, 9455, 8791` —— 9/9 存在。
根路径状态码：8002/8003/8005/8006/8007/8009/9455/8791 → 200；8010 → 404（与既往验证一致，预期）。

### 4.3 三个现役接口 + 8005 state
| 接口 | 码 | 关键返回 |
| --- | --- | --- |
| 8791 `/api/system-alert` | 200 | `{"active": false, "at": 0, "status": "ok", "text": ""}` |
| 8791 `/api/field-audit` | 200 | `{"ok": true, "total": 179, "moved": 11, "frozen_count": 167, "watching_since": 1797387064.74...}`（无字段被冻结误报失败） |
| 8791 `/api/behavior?limit=2` | 200 | `{"ok": true, "count": 69, "items": [startup...], "summary": "最近一次：动作=startup 选中=- 最高概率=-"}` |
| 8005 `/api/state` | 200 | `emotion_level="安心"`，`pad={pleasure:0.0283, arousal:0.2438, dominance:0.422}`，`valence=0.028`，`energy=0.383`，`loneliness=0.24`，`irritability=0.0`，`asleep=true` |

> 注：`/api/field-audit` 是带写入的 GET（会更新 `data/lifekernel/state/field_baseline.json` 的 watching_since），属接口自身设计；未触碰源码。

### 4.4 llm_config.json md5
- `runtime/fish_runtime/llm_config.json` → **md5 = `08e7a751fa667b668af56ad14c76d82d`**（未修改）。
- （备份 `runtime/fish_runtime.bak-20261214-162918/llm_config.json` md5 `1a79d245ec7a61a7b3b768ef2fa5b61c`，仅记录。）

### 4.5 现役 asleep / energy / loneliness 与醒来 ETA
- `data/lifekernel/state/life_state.json`：`asleep=true`，`energy=0.38527`，`loneliness=0.2407`，`valence=0.0281`，`irritability=0.0`；`_tick.at` 2026-12-16 11:21:17（新鲜）。
- **状态中没有显式 wake_after**（`wake_after=0`、`sleep_started_at=0`、`sleep_kind=''`）。
- 自动醒来规则（`_auto_sleep`，行 1261）：睡着且 `energy >= 0.85` 时醒；睡眠期精力恢复 `SLEEP_RECOVER_PER_HOUR = 0.115/h`（`life_tick.py:48`）。
- 推算 ETA：`(0.85 - 0.3853) / 0.115 = 4.04 h` → 以 11:22 为基准 **约 2026-12-16 15:24（±1 个 tick）**。
- 说明：`asleep=true` 但 `sleep_started_at=0` 说明这次入睡发生在 F-11 写入者落地之前（全仓唯一 `asleep` 写入者是 `_auto_sleep` 行 1265，醒来/下次入睡会重写该字段），不是本批代码缺陷；作为观察记录。
- `dsh_turns / mood_events` 当前无 `chat_appraisal` 落盘事件（她处于睡眠，期间无对话），与现役状态一致。

---

## 5. 发现汇总
1. **无函数被误删**：HEAD→现版 0 缺失函数，19 个改动函数删行均有替代码或明确注释（D-01/D-04/D-07/F-07/F-11/Root→DATA_ROOT）。
2. **无重复定义残留**：模块级函数 0 重复、赋值常量 0 重复；守卫测试负控可红。
3. 轻微观察（不阻断）：`_appraise_chat` 的 agency 恒为 `'other'`（self 分支不可达）；`test_route_wiring` 去重测试只覆盖 `ast.Assign`，不覆盖重复 `def`（本次独立 AST 已确认 0）；现役 `sleep_started_at=0` 为 F-11 前入睡的遗留值。
4. `emotion_level="安心"`（8005 实测）；`pad` 三轴齐；`energy 0.383 / loneliness 0.24`；醒来 ETA ≈ 15:24（由能量恢复速率推算，无显式 wake_after 字段）。

（复验临时文件已清理；未修改任何源码/配置。）
