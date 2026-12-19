# 复验：batch9 的 1 FAILED + 1 PARTIAL（蓝军，2026-12-16）
> **文档状态：historical（历史证据，非当前规范）** · 当前有效设计见 [DESIGN-INDEX.md](DESIGN-INDEX.md)

- 边界：只读取证；未 `git reset/checkout/clean`；未 kill 8791/51049；未改 `llm_config.json`（md5 仍 `08e7a751fa667b668af56ad14c76d82d`）；唯一写入是本报告。`curl /api/field-audit` 按其设计会刷新 `data/lifekernel/state/field_baseline.json`（接口自身行为）。
- 现役：8791 监听 PID 83976，启动 `11:00:20`；`standalone_webchat.py` mtime `10:59:55` → 进程加载的是当前磁盘版本（含本次修复）。

## 1) `/api/field-audit`（原 FAILED）→ VERIFIED

- `curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:8791/api/field-audit` → **200**
- JSON：`{"ok": true, "total": 179, "moved": 0, "frozen_count": 178, "watching_since": 1797387064.7384486}`（watching_since = 2026-12-16 10:11:04；179 中 178 冻结、1 个新字段首次入基线）。
- 源码接线（`runtime/fish_runtime/lifekernel/standalone_webchat.py`）：`FIELD_BASELINE` :886；`_field_audit_update(state=None)` :889-938；路由 :2151-2153 `return self._json(200, _field_audit_update())`。基线文件 `data/lifekernel/state/field_baseline.json` 存在。
- 防复发：`py -3 -m unittest tests.test_route_wiring` → `Ran 3 tests ... OK`。
- 能否拦住「函数被删而路由还在」：**能，但覆盖面窄**。
  - 负控（进程内 `delattr` 模拟删除）：`MISSING_AFTER_SIMULATED_DELETE=['_field_audit_update']` → test_1/test_3 会红；当前 `MISSING_NOW=[]`。
  - 局限：`do_GET` 共 10 个 `/api` 路由、15 次 `self._json`，通用正则 `_json\(\d+, (_[a-z_]+)\(` 只命中 2 个 helper（`_doodles`、`_field_audit_update`）；其余 9 个是 dict 字面量返回或多行调用，其中调用的 helper/常量不在检查范围。

## 2) 锚点安全阀（原 PARTIAL）→ PARTIAL（阈值已改 5；观测与文档仍有缺口）

- 调用点 `standalone_webchat.py:1615-1629`：`if int(_ANCHOR_REJECTS["n"]) >= 5:`（:1625）放行一次并记 `_ok, _why = True, "anchor_relaxed"`、清零；`elif _ok: _ANCHOR_REJECTS["n"] = 0`（:1628-1629）。
- 模拟（导入现役模块，调用真实 `_proactive_content_ok`，按调用点同一状态机；anchor=「地铁里有人弹吉他」，reply=「窗外云朵很软」，`anchor_hit=False`）：
  `[(1, False, 'no_anchor'), (2, False, 'no_anchor'), (3, False, 'no_anchor'), (4, False, 'no_anchor'), (5, True, 'anchor_relaxed')]`
- 非 `no_anchor` 拒绝不推进计数：`too_long:320` 连试 3 次，`counter=0`。
- 空锚点 fail-open 仍在：anchor=`''` / `'   '` / `None` → `(True, 'ok')`（§25.2 已写明「保持」）。
- 判断：**更接近硬门**（3→5，前 4 次都真拒）。偏差在代码注释 :1618-1622 与 `docs/plan-g §25.2`（:883-889）均如实写明「有意取舍、与 research-c §3.3.4 有偏差」。
- 残留（是否「看似修了其实没接线」）：
  1. **`anchor_relaxed` 没有任何持久化/日志**：成功分支 `_plog`（:1640-1644）只写 `anchor_hit`（放行时为 False）、`has_question`，不含 reason；全仓 grep `anchor_relaxed` 仅 :1620 注释与 :1626 赋值。注释/plan-g:771「并记 anchor_relaxed」在落盘层面不成立，事后无法从日志区分「放行」与「命中锚点」。
  2. **无测试护栏**：`tests/` 中 grep 不到 `_ANCHOR_REJECTS`，阈值 5 只靠源码+本次模拟验证。
  3. **§24.3 旧数字**：`docs/plan-g:769-772` 仍写「3 次…第 3 次放行」，与代码 5 矛盾；代码注释 :1622 又指向 `docs/plan-g §24`（即指到旧数字）。

## 3) 注释漂移（initiative_bridge）→ PARTIAL

`grep -n '空记录\|state_uncomputable' runtime/fish_runtime/lifekernel/initiative_bridge.py`：
- `:53` → 「上层 …decide 对空记录按 state_uncomputable 静默拒绝」✅ 已修，指定行不再有「空记录按 asleep」。
- `:62` → `LOG_RD.warning("主动性决策记录不可用，按 asleep 处理：%s", exc)` ❌ 仍写 asleep（异常路径返回 None，上游 `decide(None)` 实为 `state_uncomputable`）。
- 另：`initiative_engine.py:100` 仍写「空记录判为 asleep 而静默拒绝」。行为侧 `initiative_chat_policy.decide` :54-55 `if not record: return state_uncomputable` 未变。

## 4) 回归

- Python（基线口径，逐模块 `py -3 -m unittest tests.<mod>`）：**29 模块 / 207 tests / 0 失败**（含 test_route_wiring 3 OK、test_proactive_content_gate 16 OK、test_selfcare_sleep 10 OK）。
  - 备注：用 `unittest discover -s tests` 聚合跑为 207 tests / 3 failures（test_memory_brain_cleanup ×1、test_proactive_content_gate ×2），这三条单独跑均绿，属模块级 env/路径/顺序依赖，不是本批断言失败；但说明测试隔离性有隐患。
- Node：`dsh-plugin/lysmor-companion` → `node --test tests/`：**tests 74 / pass 74 / fail 0 / skipped 0**。
- 9 端口：8002 200 / 8003 200 / 8005 200 / 8006 200 / 8007 200 / 8009 200 / 8010 404 / 9455 200 / 8791 200（与基线一致）。
- `8791 /api/system-alert`：`{"active": false, "at": 0, "status": "ok", "text": ""}`
- `8005 /api/state`：`emotion_level=安心`，`asleep=True`，`energy=0.348`，`loneliness=0.2277`。
- `llm_config.json` md5：`08e7a751fa667b668af56ad14c76d82d`（与基线一致）。
- 醒来 ETA：`_auto_sleep`（:1242）醒条件 `asleep and energy >= 0.85`；睡眠恢复 `SLEEP_RECOVER_PER_HOUR=0.115/h`（life_tick.py:48）。energy 0.348 → 0.85 需约 4.37h；last_update 11:01:50，now 11:02:50 → **ETA ≈ 2026-12-16 15:24:45**。
- 观察：`asleep=True` 但 `sleep_started_at=0`。本次入睡发生在 `sleep_changed_at=10:36:35`，早于 F-11 写入逻辑/由旧版本落盘继承，且唤醒时本就清 0；plan-g §24.5 已注明，下次翻转起才有值。

## 5) 判定与「看似修了其实没接线」

1. **field-audit：VERIFIED** — 现役 200 + 字段齐全，函数/常量/路由都在，3 条接线测试 OK；通用路由检查只覆盖 2/10 路由。
2. **锚点安全阀：PARTIAL** — 阈值 5 与偏差说明到位、更接近硬门；但 `anchor_relaxed` 未落盘、阈值无测试、§24.3 仍是 3。
3. **注释漂移：PARTIAL** — :53 已修；:62 日志与 initiative_engine.py:100 仍写 asleep。

**仍像「修了但没完全接线」的点**：(a) `anchor_relaxed` 只在内存变量里，无可观测记录；(b) 安全阀阈值 5 无回归测试；(c) `test_route_wiring` 的通用检查只覆盖单行 `_json(数字, _helper(` 形态；(d) 已解释项：`sleep_started_at` 当前为 0（生产者只在下一次翻转写）。