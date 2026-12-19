# G 批 5 独立验证报告（2026-12-16）
> **文档状态：historical（历史证据，非当前规范）** · 当前有效设计见 [DESIGN-INDEX.md](DESIGN-INDEX.md)

> 验证者：verify-batch5（独立蓝军）。只取证、不下结论；每条给命令与输出摘录。
> 窗口：2026-12-16 09:17–09:28（Asia/Shanghai）。
> 工作区：`D:\DSH-PLUGIN\Lysmor`（`git status --porcelain` = 155 项未提交改动）。**全程未执行 git reset / checkout / clean。**
> 控制台为 GBK（中文会乱码）：所有输出重定向到 UTF-8 文件后再读；`py -3` 运行；HTTP 探测同时用 Python urllib 与 `curl`。

## 0. 判定总览

| # | 项 | 判定 | 一句话证据 |
| --- | --- | --- | --- |
| 1 | F-04 importance/rumination 不再空转 | **VERIFIED** | 6h 半衰 0.4→0.2、`exp(-t/10800)` 精确吻合；现役 state 两键真实存在且按同一常数衰减；e2e 比值 1.878 (>1.5)；25 条测试 OK |
| 2 | F-07 代谢速率 | **VERIFIED** | 常数 0.060/0.080/0.030；现役 3 个连续 60s tick 速率精确为 0.0600/0.0800/−0.0300 h⁻¹；隔离曲线 9.17h/5.00h/16.67h |
| 3 | F-06 PAD 量纲 | **PARTIAL** | `mood_prompt_core` dominance 已 clamp 0..1，现役 pad 三值都在量纲内；但真正喂提示词/面板的 `state["pad"]` 由 `life_tick.derive_pad` 产出，仍 clamp −1..1（极端状态可 −0.3） |
| 4 | D-14 仲裁可读 | **PARTIAL** | 端点/limit 夹取/过滤都按代码工作；但现役日志 42 条全是 startup，仲裁决策行（webchat:1256-1260）没有 `action` 字段，`?action=` 与 summary 的「动作=」在真实决策上不可用 |
| 5 | D-22 体检工具 | **VERIFIED** | 根目录与 /tmp 两次输出完全一致；两条读路过滤归档 ✅、`create_time/importance` 缺 0 条、队列文件缺失算「零积压」✅（隔离数据目录实测） |
| 6 | 生活事件入记忆 | **PARTIAL** | food True/False/True、sleep True、metadata 齐全（隔离库实测）；但 `_self_care_once("rest")` 写的是 **water** 记忆（接错线），且 rest 使精力永不降到 0.15 → 现役 sleep 记忆结构性不可达 |
| 7 | 端口口径 | **VERIFIED** | Hub `SERVICES` 聊天=8791；`/api/status` 聊天 ok=true；`index.html` 8001 残留 0；`voice_loop.HER_API` 默认 8791；8004 未监听属设计（TLS 证书缺失才起 HTTPS） |
| 8 | 回归 | **VERIFIED** | Python 18 模块 125 条全 OK；插件 build 通过 + `node --test` 65/65；`llm_config.json` md5 前后一致；8 个端口 200 + 8001/8004 设计内不监听 + system-alert ok |

**合计：VERIFIED 5 / PARTIAL 3 / FAILED 0。** 未发现 FAILED 项。

### 0.1 取证快照（验证期间被测文件在变，判定以此快照为准）

| 文件 | mtime | md5 |
| --- | --- | --- |
| `runtime/fish_runtime/lifekernel/life_tick.py` | 2026-12-16 09:14:48 | `430c25ee660c02ac8bc94ccfd79ca03e` |
| `runtime/fish_runtime/lifekernel/standalone_webchat.py` | 2026-12-16 09:26:36 | `85cbb61938ba15344eb19f6685a0dba5` |
| `runtime/fish_runtime/lifekernel/mood_prompt_core.py` | 2026-12-16 09:14:48 | `0a69d34e3b2d0a30d7de1f44d3c3bc33` |
| `runtime/fish_runtime/lifekernel/initiative_engine.py` | 2026-12-16 09:18:05 | `57dfb07def8ed8bbd67c4ef2c7a9e3ed` |
| `runtime/fish_runtime/lifekernel/initiative_chat_policy.py` | 2026-12-15 21:00:11 | `f15e141ef4b20f1f0867cc9051f3410f` |
| `code/tools/check_memory_sync.py` | 2026-12-16 09:07:04 | `2f1a2fced3ad596fa67cd2229e8dd965` |
| `code/hub/server.py` | 2026-12-16 09:09:30 | `4999c0036fd8a736c772591b5d0f3532` |
| `code/hub/static/index.html` | 2026-12-16 09:10:14 | `97d27fbddacfddc82b55f95f8277c7d8` |
| `code/lab/voice/voice_loop.py` | 2026-12-16 09:09:30 | `26594d4efcd03fb6132d3365f6486422` |
| `runtime/fish_runtime/llm_config.json` | — | `08e7a751fa667b668af56ad14c76d82d`（前后一致） |

> 注：`standalone_webchat.py` 在 09:26:36 又被改过一次（行号相对 09:19 的读取整体后移约 30 行）。本报告引用的行号与结论均以 md5 `85cbb619…` 为准；该 md5 在 09:26:56 / 09:27:42 两次复核未变，测试与探针已在该快照上重跑。

---

## 1. F-04 importance / rumination 不再空转 —— VERIFIED

### 1.1 代码事实

`runtime/fish_runtime/lifekernel/life_tick.py`：

- `integrate()` 131-146 行：`imp = clamp(state["importance"], 0.6)`、`rum = clamp(state["rumination"], 0.5)`；`imp = imp * 0.5 ** (hours / 6.0)`（6h 半衰）、`rum = rum * exp(-dt / 10800)`；仅当 `not asleep and loneliness >= 0.4` 时 `rum += 0.02 * hours`；随后写回 `out["importance"] / out["rumination"]`。
- `half_life()` 89-96 行：`base * (0.6+0.8*imp) * (1.0+0.8*rum) * (1.4-0.8*res)`，即研究里的乘法修正。
- `apply_events()` 236-254 行：对每个已应用事件取 `max|Δ|`（`_maxd`），`_imp_ev = clamp(0.3 + 2.0*_maxd)`，仅当大于现值才写 `importance`；`_maxd>0` 且 `valence/oxytocin/serotonin` 任一为负时 `_rum_ev = clamp(0.4+0.6*_imp_ev)` 写 `rumination`。
- `BASE_HALF_LIFE` 29-36 行仍是 irritability 900 / anger 1500 / worry+ 2400 / sadness 4200 秒。

### 1.2 自算核对（隔离进程，直接调用模块）

```
=== F-04 importance (6h half-life) ===
  t=+ 0h importance=0.800000 (expect 0.8000)
  t=+ 6h importance=0.400000 (expect 0.4000)
  t=+12h importance=0.200000 (expect 0.2000)
  t=+18h importance=0.100000 (expect 0.1000)
=== F-04 rumination (exp(-t/10800)) ===
  t=+1h quiet=0.429919 (expect 0.429919) lonely=0.449919 asleep=0.429919
  t=+3h quiet=0.220728 (expect 0.220728) lonely=0.280728 asleep=0.220728
  t=+6h quiet=0.081201 (expect 0.081201) lonely=0.201201 asleep=0.081201
  t=+9h quiet=0.029872 (expect 0.029872) lonely=0.209872 asleep=0.029872
```

- `0.6 * exp(-1) = 0.220728`：3h 反刍值与任务给的 0.2207 一致。
- `lonely`（`loneliness=0.5`）比 `quiet` 多 `0.02×h`（3h 多 0.06），`asleep=True` 时与 quiet 完全相同 → 「仅独处 awake 且 loneliness≥0.4 才缓升」成立。

### 1.3 端到端：同样 1 小时，大事 vs 小事

```
=== F-04 end-to-end: same 1h, big vs small event ===
  big  sadness=0.568982 (half-life=8768.1s)
  small sadness=0.303029 (half-life=2616.6s)
  ratio=1.878  (requirement > 1.5x) -> PASS
```

- 输入：`sadness=0.8`，big=`importance 0.95 / rumination 0.8`，small=`0.05 / 0.05`，`trait_resilience=0.58`。
- 比值 1.878 > 1.5，满足「显著大于」判据；两根半衰期分别 8768.1s / 2616.6s，差距来自乘法修正而不是强度。

### 1.4 现役 `data/lifekernel/state/life_state.json`：两键真实存在且在变

```
2026-12-16 09:17  importance = 0.594651   rumination = 0.487248
2026-12-16 09:19  importance = 0.592035   rumination = 0.481088
2026-12-16 09:26  importance = 0.584108   rumination = 0.462735   loneliness = 0.164   asleep = false
```

09:21→09:24 对同一文件取样两次（`last_update` 相差 180.04s）：

```
a: last_update=1797384081.3555 importance=0.589759 rumination=0.475771
b: last_update=1797384261.3971 importance=0.586362 rumination=0.467906
d_last_update = 180.04s
rate_importance_per_h = -0.06792   # 解析值 0.589759*0.5^(180.04/21600) = 0.586361
rate_rumination_per_h = -0.15726   # 解析值 0.475771*exp(-180.04/10800) = 0.467905
rate_loneliness_per_h = +0.03999   # LONELY_PER_HOUR=0.040
```

→ 现役不是「写进去的常数」：两次读数与 6h 半衰 / 10800s 常数逐位吻合（`0.586362` vs 解析 `0.586361`，`0.467906` vs `0.467905`）。

### 1.5 测试与锁定条目

```
$ py -3 -m unittest tests.test_life_tick_closure -v
Ran 25 tests in 0.149s
OK
```

锁 F-04 的是 `ImportanceRuminationTests` 的 **6 条**（单独跑 `Ran 6 tests … OK`）：

| 测试 | 锁的行为 |
| --- | --- |
| `test_integrate_decays_importance_by_six_hour_half_life` | 0.8 → 6h 0.4 / 12h 0.2 |
| `test_rumination_decays_on_research_constant` | `0.6*exp(-1)` @3h |
| `test_rumination_grows_only_when_awake_and_lonely` | 独处+lonely 才 +0.02/h，睡着不涨 |
| `test_big_event_raises_importance_and_negative_raises_rumination` | `max|Δ|` → importance 1.0；负性 → rumination 1.0 |
| `test_positive_event_does_not_raise_rumination` | 正向事件不抬反刍 |
| `test_big_event_emotion_lasts_longer_than_small_one` | 1h 后大事剩余 > 小事×1.5 |

---

## 2. F-07 代谢速率 —— VERIFIED（附阈值口径纠正）

### 2.1 常数

```
life_tick.py:42  HUNGER_PER_HOUR = 0.060
life_tick.py:43  THIRST_PER_HOUR = 0.080
life_tick.py:44  ENERGY_PER_HOUR = 0.030
（另：SLEEP_RECOVER_PER_HOUR=0.115，SLEEP_NEED_FACTOR=0.80）
```

### 2.2 阈值口径（重要：0.60/0.55 不是行为触发点）

`standalone_webchat.py` 里这两处字样确实存在，但它们在 `_proactive_context()` 里、只负责给提示词加**身体线索**：

```
775: if n("hunger") >= 0.60:  # F-07：与研究口径一致（0.05→0.60 约 9.2h）  → cues.append(胃里空落落的)
777: if n("thirst") >= 0.55:  # F-07：0.15→0.55 约 5h            → cues.append(嘴里有点干，想喝点温的)
```

真正的自主进食/喝水/休息触发点在 `initiative_engine.py`：

```
initiative_engine.py:68  WATER_THRESHOLD = 0.65
initiative_engine.py:69  FOOD_THRESHOLD = 0.70
initiative_engine.py:70  REST_ENERGY_THRESHOLD = 0.30
（318/326/334 行据此生成 seek_water / seek_food / rest 意图）
```

派发到 self-care 的唯一入口在 `standalone_webchat.py:1239-1240`：

```
care = {"seek_water": "drink", "seek_food": "eat", "rest": "rest"}.get(str(kind0 or ""))
if care and not pol.get("allow"):
```

`initiative_chat_policy.py:24` `CHAT_INTENTS = {"continue_topic","seek_connection"}`；三个 care 意图落到 `not_chat_intent`（allow=False, intent=kind）→ 走 self-care 分支。

### 2.3 从现役读数到阈值还要多久（09:19 读数）

| 量 | 现役值 | 提示词线索阈值 | 到线索阈值 | 行为阈值 | 到行为阈值 |
| --- | --- | --- | --- | --- | --- |
| hunger | 0.3197 | 0.60 | 4.67h | 0.70（eat） | **6.34h** |
| thirst | 0.2790 | 0.55 | 3.39h | 0.65（drink） | **4.64h** |
| energy | 0.3382 | — | — | 0.30（rest） | **1.27h** |
| energy | 0.3382 | — | — | 0.15（auto-sleep） | 6.27h（实际不可达，见 §6） |

### 2.4 隔离 state 复算三条曲线

```
=== F-07 isolated curves (integrate) ===
  hunger 0.05 -> at t=9.17h = 0.6000 (target 0.60)
  thirst 0.15 -> at t=5.00h = 0.5500 (target 0.55)
  energy 0.80 -> at t=16.67h = 0.3000 (target 0.30)
```

（`(0.60-0.05)/0.060=9.1667`、`(0.55-0.15)/0.080=5.0`、`(0.80-0.30)/0.030=16.667`，用 `integrate()` 推进到该时刻后读数一致。）

### 2.5 现役速率（两次读数 + 差值）

70 秒窗口，直接读 state 文件两次：

```
a: last_update=1797383883.94 hunger=0.3184535657 thirst=0.2772782913 energy=0.3388486747
b: last_update=1797384021.34 hunger=0.3207435793 thirst=0.2803316427 energy=0.3377036680
d_last_update = 137.40s   （首个读数比墙钟旧 69.4s：LIFE_TICK_MIN_SEC=60 节流 + 循环在 LLM 轮次里阻塞）
rate_hunger_per_h = +0.060000
rate_thirst_per_h = +0.080000
rate_energy_per_h = -0.030000
```

另外用 2s 轮询抓「每 tick 一步」的干净差值（60s 一步，连续 3 步）：

```
steps: dlu=60.0 dh=0.001 rate_h=0.06 rate_t=0.08 rate_e=-0.03 rate_imp=-0.06791 rate_rum=-0.15729
       dlu=60.0 dh=0.001 rate_h=0.06 rate_t=0.08 rate_e=-0.03 rate_imp=-0.06778 rate_rum=-0.15638
       dlu=60.0 dh=0.001 rate_h=0.06 rate_t=0.08 rate_e=-0.03 rate_imp=-0.06767 rate_rum=-0.15555
```

→ 与 0.060/0.080/−0.030 逐位一致；墙钟 70s 与 `last_update` 137.4s 的差不是「速率翻倍」，而是首个读数滞后于落盘节流，按 `last_update` 归一后精确。

### 2.6 「阈值也会被触发」的动态证据（48h 模拟，按现役分支逻辑）

以现役 state 为起点、60s 步长、先 auto-sleep 再按 0.65/0.70/0.30 派发 self-care：

```
care events (kind@hours, after-state):
   rest@+1.23h  H=0.397 T=0.382 E=0.600
   drink@+4.60h H=0.599 T=0.000 E=0.499
   eat@+6.30h   H=0.151 T=0.136 E=0.448
   rest@+11.23h … drink@+12.73h … eat@+15.47h …（48h 共 16 次）
min awake energy: 0.2997    sleep flips: []
```

→ 喝/吃/歇三类阈值都会被真实触发；同时暴露 rest 会把 E 顶到 0.60、使 E 永远到不了 0.15（见 §6.3）。

---

## 3. F-06 PAD 量纲 —— PARTIAL

### 3.1 判据部分（通过）

`mood_prompt_core.py:580-585`：

```
dominance = self._clamp(
    0.5 + 0.35 * (dopamine - 0.5) - 0.3 * (cortisol - 0.2) + 0.2 * (serotonin - 0.65),
    0.0,
    1.0,
)
```

（577-579 行注释即 F-06：P∈[−1,1]、A∈[0,1]、D∈[0,1]。）

现役 `GET http://127.0.0.1:8005/api/state`：

```
pad = {'pleasure': 0.0757, 'arousal': 0.219, 'dominance': 0.4319}
dims ok: pleasure[-1,1]=True arousal[0,1]=True dominance[0,1]=True
（09:26:34 复查：{'pleasure': 0.072, 'arousal': 0.2171, 'dominance': 0.4297}）
```

### 3.2 为什么只给 PARTIAL

提示词里的 PAD 行与面板读的是**内核派生值**，不是上面那个被 clamp 到 0..1 的局部变量：

```
mood_prompt_core.py:1273  _pad = getattr(self, "_pad", None) or {}
mood_prompt_core.py:1274  _pad_v = float(_pad.get("pleasure", valence))
mood_prompt_core.py:1276  _pad_d = float(_pad.get("dominance", dominance))
（self._pad 来自 state.get("pad")，即 life_tick.derive_pad 的产物）
```

而 `life_tick.derive_pad()`（264-274 行）对 dominance 用的是 −1..1：

```
dominance = _clamp(0.5 + 0.40*v + 0.20*(e-0.5) - 0.30*cor, -1.0, 1.0)
```

负控（极端但合法的输入）：

```
derive_pad({'valence': -1.0, 'energy': 0.0, 'cortisol': 1.0, 'adrenaline': 1.0})
  => {'pleasure': -1.0, 'arousal': 0.45, 'dominance': -0.3}
```

→ 现役 pad 恰好都在量纲内（公式自然落在 0.2~0.8），但「D∈[0,1]」这个声明在**权威来源**上没有落地；一旦出现强负价态+高皮质醇，面板/提示词会打印「掌控 −0.30」。这是「修在分支、被另一条路覆盖」。

---

## 4. D-14 仲裁可读 —— PARTIAL

### 4.1 端点行为（通过部分）

代码：`standalone_webchat.py:1789` 起；`limit = max(1, min(200, limit))`；`?action=` 精确匹配 `obj["action"]`；`count = len(items)`（匹配总数），`items = items[-limit:]`，`summary` 取最后一条的 `selected`/`probabilities`。

```
$ curl -4 -s --noproxy '*' "http://127.0.0.1:8791/api/behavior?limit=3"
{"ok": true, "count": 42, "items": [{"at":"1797383559","action":"startup",…}, …3 条…],
 "summary": "最近一次：动作=startup 选中=- 最高概率=-"}
HTTP=200

?limit=3   → ok=True count=42 items_len=3
?limit=0   → ok=True count=42 items_len=1        （夹到 1 ✅）
?limit=-5  → ok=True count=42 items_len=1
?limit=999 → ok=True count=42 items_len=42
?action=startup → ok=True count=42 items_len=20  （默认 limit 20）
?action=chat    → ok=True count=0 items_len=0 summary=''   （过滤确实排除全部 startup ✅）
```

`?limit=0` 返回的是最新一条（`at=1797383901`），`?limit=3` 返回 3559/3704/3901，均为 tail 截取，符合实现。

### 4.2 为什么只给 PARTIAL

`data/logs/behavior_arbiter.jsonl` 当前内容分布：

```
n=42   behavior={'arbiter': 42}   action={'startup': 42}
first 2026-12-14 16:33:45  last 2026-12-16 09:18:21（= 现役进程 PID 72784 启动时刻）
```

即：**日志里只有进程启动行，没有任何一次真实仲裁决策**。而真实决策的写点在 `standalone_webchat.py:1256-1260`：

```
_blog({"at": "%.0f" % now, "mode": behavior_mode,
       "selected": arb.get("selected"),
       "base_weights": arb.get("base_weights"),
       "probabilities": arb.get("probabilities"),
       "error": arb.get("error")})
```

没有 `action` 字段（用的是 `mode`/`selected`）。后果：

- `?action=` 永远匹配不到真实决策行；
- `summary` 的「动作=」在决策行上恒为空、「选中=」只对决策行有意义 → 现役只能看到 `动作=startup 选中=- 最高概率=-`。

→ 端点本身按代码工作（limit 夹取、过滤、ok/count/items 都合理），但「她为什么选这个动作」在现役数据上仍读不出来。

---

## 5. D-22 体检工具 —— VERIFIED

### 5.1 两个工作目录各跑一次

```
$ cd /d/DSH-PLUGIN/Lysmor && py -3 code/tools/check_memory_sync.py            # EXIT=1
$ cd /tmp && py -3 /d/DSH-PLUGIN/Lysmor/code/tools/check_memory_sync.py      # EXIT=1
```

两次输出**逐字一致**，关键行：

```
=== 1b) 两条读路只认 active ===
  ✅ 空间/主动消息 recall.py 过滤归档
  ✅ 视频/陪玩 server.py 过滤归档
=== 2) 各通道 ===
  ❌ 通道 food     0 条，最新 #0「」
  ❌ 通道 water    0 条，最新 #0「」
  ❌ 通道 sleep    0 条，最新 #0「」
  ⏭  toilet / taste  内核版没有这个机制（旧桌面版专用）
  ✅ 通道 video_call   1 条，最新 #16「我：我们刚才在看海，你记得吗」
  ✅ 通道 companion   18 条，最新 #19「我：你是谁 / 她：我是小满呀」
=== 4) 写队列 ===
  ✅ 队列不积压            0 条
  ✅ 没有丢件/失败         dropped=None failed=None
  ✅ 没有卡住的残留
=== 5) 元数据完整 ===
  ✅ create_time / importance 齐全    缺 0 条
有 3 条没过 ❌
```

（库：总 19 / active 19 / 已归档 0。）

### 5.2 「队列文件缺失 = 零积压」的隔离实测

现役 `data/video/pending_memories.json` 存在，所以上面走的是「存在」分支。为验证缺失分支，用隔离数据根（只放一份 livingmemory.db、没有 video 目录）：

```
$ LYSMOR_DATA_DIR=<tmp> py -3 code/tools/check_memory_sync.py    # EXIT=1
=== 4) 写队列 ===
  ✅ 队列文件可读    尚未产生队列文件（零积压）
=== 5) 元数据完整 ===
  ✅ create_time / importance 齐全    缺 0 条
```

→ 缺失不再判 ❌，而是「零积压」；退出码 1 仍来自 3 个通道 0 条。

### 5.3 现存 ❌ 的真实含义

| ❌ 项 | 真实含义 |
| --- | --- |
| 通道 food 0 条 | 还没有任何一条 `source=food` 的生活记忆写出。**不等于「没修」**：代码路径存在且隔离实测可写（§6.2）；现役只是还没达到行为阈值（hunger 0.327 < 0.70），预计 ~6.3h 后吃第一顿。 |
| 通道 water 0 条 | 同上（thirst 0.288 < 0.65，预计 ~4.6h 后触发喝水）；另外 §6.3 的 rest→water 错接会让「休息」污染这一通道。 |
| 通道 sleep 0 条 | 代码路径存在且隔离实测可写，但现役**结构性不可达**（§6.3）：rest 在 E≤0.30 把精力抬到 0.60，而入睡只在 E≤0.15 且 `_auto_sleep` 是 `asleep` 唯一写者 → 48h 模拟 0 次入睡。 |

---

## 6. 生活事件入记忆 —— PARTIAL

### 6.1 代码与两处调用

`standalone_webchat.py:935` `_remember_life_event(kind, note="", *, now=None, window_sec=7200, importance=0.3)`：按 `metadata like '%"source": "<kind>"%'` 取最近一条，`now - create_time < window_sec` 则直接 `return False`；否则插入 `documents`，metadata = `{source, importance, status:"active", create_time, channel, at}`，成功后写 `runtime_events.jsonl` 的 `life_memory`。

两处调用：

| 位置 | 调用 | 说明 |
| --- | --- | --- |
| `:884`（`_self_care_once` :861） | `_remember_life_event("food" if kind == "eat" else "water", now=now)` | 吃/喝；默认 2h 去重 |
| `:997`（`_auto_sleep` :979） | `_remember_life_event("sleep", "我睡着了"…, window_sec=3600, importance=0.35)` | 入睡/醒来各一条 |

### 6.2 隔离库实测（临时数据根 + 真 sqlite + 重载模块）

```
food#1 (t=T)        -> True
food#2 (t=T+60)     -> False
food#3 (t=T+7300)   -> True
sleep#1 (t=T+10)    -> True
water#1 (t=T+20)    -> True

id=1 source='food'  importance=0.3  create_time=1800000000.0 status='active' has_create_time=True text='我吃了点东西，胃里暖了一下'
id=2 source='food'  importance=0.3  create_time=1800007300.0 status='active' has_create_time=True
id=3 source='sleep' importance=0.35 create_time=1800000010.0 status='active' has_create_time=True text='我睡着了'
id=4 source='water' importance=0.3  create_time=1800000020.0 status='active' has_create_time=True text='我喝了点水'
```

单元测试同样是这两条（`LifeEventMemoryTests`，`Ran 2 tests … OK`）。

### 6.3 两个接线缺陷（实测）

**(a) `rest` 被记成 `water`（接错线）** —— `:884` 的三元只区分 `eat` 与「其它」，而派发侧 `:1239` 会把 `rest` 传进来：

```
$ 隔离库，state.energy=0.31，首次调用 _self_care_once("rest", T)
self_care('rest') dispatched -> True
rows = 1
id=1 source='water' text='我喝了点水' channel='water'
energy after rest = 0.61 last_self_care = {'rest': 1800000000.0}
```

她「歇了一会儿」会写一条「我喝了点水」；且 water 通道 2h 去重会连带压掉随后真实的喝水记忆。

**(b) 自动睡眠不可达** —— `_auto_sleep`（:979）唯一翻转条件 `flip = (not asleep and energy <= 0.15) or (asleep and energy >= 0.85)`（:988），`st["asleep"] = not asleep`（:992）是全仓唯一 `asleep` 写点（`code/video/server.py`、`code/houseviz/server.py`、`code/tools/vitals.py` 等只读）。而 rest 在 `energy <= 0.30` 时把精力 +0.30：

```
48h 模拟：rest@+1.23h → E=0.600；rest@+11.23h → E=0.600；… 16 次 care
min awake energy = 0.2997
sleep flips = []          # 48 小时内一次入睡都没有
```

→ 只要 rest 分支存在且优先级在 0.30 生效，E 永远在 0.30–0.60 之间震荡，到不了 0.15；F-09 的「会累会睡」在现役不会发生，sleep 记忆通道也就永远是 0。

### 6.4 为什么现役仍是 0 条

| 事实 | 值/证据 |
| --- | --- |
| 现役读数（09:26:34） | hunger 0.3267 / thirst 0.2883 / energy 0.3347 / asleep false |
| 行为阈值 | hunger≥0.70、thirst≥0.65、rest≤0.30、入睡≤0.15 |
| 上一次自助进食 | `last_self_care.eat = 1797368845.6` → 2026-12-16 05:07，**早于**本轮代码 mtime（09:14）与进程启动（09:18:21, PID 72784） |
| 运行日志 | `data/logs/runtime_events.jsonl` 无任何 `life_memory` 事件 |
| 预计 | 喝水 ~+4.6h、吃饭 ~+6.3h、休息 ~+1.3h（休息会写错成 water）；入睡永不 |

→ 0 条的主因是「她还没真的饿/渴到阈值 + 睡眠不可达 + 05:07 那次进食发生在打补丁之前」，不是写入链路完全没接。

---

## 7. 端口口径（上一轮 PARTIAL 的根因） —— VERIFIED

### 7.1 聊天端口与 Hub 状态

```
code/hub/server.py:45  SERVICES = [
code/hub/server.py:49      # 2026-12-16（D-22 连带）：聊天早就搬到现役鱼脑 8791 了（code/webchat/server.py 桩栈退役），
                            # 这里还探 8001，于是 Hub 上「聊天」永远显示离线
code/hub/server.py:50      ("聊天", 8791), ("画廊", 8002), ("视频", 8003), ("生命面板", 8005),
                            ("记忆星图", 8006), ("大平层", 8007), ("Hub", 8009), ("她的手", 8010)
```

```
$ curl -4 -s --noproxy '*' http://127.0.0.1:8009/api/status
{"ok": true, "services": [{"name": "\u804a\u5929", "port": 8791, "ok": true}, {"name": "\u753b\u5eca", …}]}
（Python 解码：'聊天' port=8791 ok=True；8 个服务全部 ok=True，hub ok=True）
```

### 7.2 8001 残留与语音端点

```
$ grep -o 8001 code/hub/static/index.html | wc -l
0
$ grep -o 8791 code/hub/static/index.html | wc -l
5
$ grep -n 'HER_API' code/lab/voice/voice_loop.py
36: # 2026-12-16：默认端点从 8001（退役桩栈）改为现役鱼脑 8791，否则语音唤醒后发不出去。
37: HER_API = os.environ.get("LYSMOR_HER_API") or "http://127.0.0.1:8791/api/send"
```

### 7.3 8004 为什么不算故障

```
code/video/server.py:120  TLS_DIR  = os.path.join(_DATA_DIR, "tls")
code/video/server.py:121  TLS_CERT = os.path.join(TLS_DIR, "server.crt")
code/video/server.py:122  TLS_KEY  = os.path.join(TLS_DIR, "server.key")
code/video/server.py:123  SSL_PORT = int(os.environ.get("VIDEO_SSL_PORT", "8004"))
code/video/server.py:124  TLS_READY = os.path.exists(TLS_CERT) and os.path.exists(TLS_KEY)
code/video/server.py:4173/4190  if TLS_READY:  … web.TCPSite(..., SSL_PORT, ssl_context=_ssl_context())
```

`ls data/tls/` → 目录不存在 → `TLS_READY=False` → 只起 8003(HTTP)，8004(HTTPS) 按设计不起。8004 只服务「手机在 https 页面里才肯给麦克风」这一条场景；PC 端 8003 正常（`/api/companion/status` 200）。Hub 权限页对这条的对外说法即「8003 在线 · 手机端 HTTPS 证书缺失（8004 受限）」（`code/hub/server.py:443`）。

### 7.4 仍然残留的 8001（不影响现役，但值得登记）

| 位置 | 内容 |
| --- | --- |
| `code/webchat/standalone_server.py:32` | `PORT = int(os.environ.get("WEBCHAT_PORT") or 8001)`（退役桩栈默认值） |
| `code/app/launch_with_check.py:83` | `("网页聊天", int(ports.get("chat") or 8001), fish_chat, "FISH_STANDALONE_PORT")`，启动时在 :60-62 注入 `env[port_env] = str(port)` |
| `dsh-plugin/lysmor-companion/src/bridge.js:61` | 端点发现回退列表仍含 8001（`[8001, 8788, 8791, 8899]`），属兼容探测 |

现役 `config.json` 不存在（仓库与 `~/.dsh/lysmor-companion/config.json` 都没有 `ports`），所以走 `launch_with_check.py` 这条启动路径时 chat 会被注入 **8001**；而现役是由 `重启并验证.cmd` 启动（设置 `LYSMOR_DATA_DIR`、检查 8791，不覆盖端口），`standalone_webchat.py:55` 默认 `8791`。→ 两条启动路径口径不一致，是后续会咬人的残留（不是当前故障）。

---

## 8. 回归 —— VERIFIED

### 8.1 Python：18 个模块逐个跑，125 条全过

```
for f in tests/test_*.py; do py -3 "$f"; done
```

| 模块 | 条数 | 结果 |
| --- | --- | --- |
| test_chat_context | 4 | OK |
| test_gate | 13 | OK |
| test_http_retry | 5 | OK |
| test_initiative_bridge | 5 | OK |
| test_initiative_engine_state | 2 | OK |
| test_initiative_policy | 4 | OK |
| test_kernel_event_queue | 4 | OK |
| test_life_tick_closure | 25 | OK |
| test_memory_recall | 3 | OK |
| test_outcome_tracker | 6 | OK |
| test_proactive_state | 4 | OK |
| test_release_scripts | 2 | OK |
| test_security_paths | 1 | OK |
| test_standalone_llm_provider | 10 | OK |
| test_standalone_prompt | 11 | OK |
| test_static_safety | 6 | OK |
| test_video_paths | 2 | OK |
| test_video_text_utils | 18 | OK |
| **合计** | **125** | **0 失败** |

### 8.2 插件

```
$ cd dsh-plugin/lysmor-companion && node build.mjs
built lib/                       # EXIT=0
$ node --test tests/
# tests 65
# pass 65
# fail 0
# cancelled 0
# skipped 0
# todo 0
# duration_ms 20148.6337          # EXIT=0
```

### 8.3 测试没有改 `llm_config.json`

```
$ md5sum runtime/fish_runtime/llm_config.json   # 测试前
08e7a751fa667b668af56ad14c76d82d
$ md5sum runtime/fish_runtime/llm_config.json   # 全部测试后
08e7a751fa667b668af56ad14c76d82d   → MD5_UNCHANGED
```

### 8.4 端口矩阵 + /api/system-alert

| 端口 | 用途（configure.py:38-48 默认端口表） | HTTP | 实测 |
| --- | --- | --- | --- |
| 8001 | chat（旧桩栈） | 拒绝连接 | 现役聊天已迁 8791，设计内不监听 |
| 8002 | gallery | 200 | `/api/doodles` → `[]` |
| 8003 | video | 200 | `/api/companion/status` → `{"history":0,"idle":null,"pending":0}` |
| 8004 | video_https | 拒绝连接 | `TLS_READY=False`（无 data/tls），设计内不监听 |
| 8005 | life | 200 | `/api/state`（含 pad） |
| 8006 | brain | 200 | `/api/stats` → memories 19 |
| 8007 | house | 200 | `/api/house` |
| 8009 | hub | 200 | `/api/status` ok=true |
| 8010 | hands | 200 | `/health` → `{"ok":true,"stopped":false}` |
| 8791 | 现役鱼脑/聊天 | 200 | `/api/health` → `mode=standalone` |

```
$ curl -4 -s --noproxy '*' http://127.0.0.1:8791/api/system-alert
{"active": false, "at": 0, "status": "ok", "text": ""}   HTTP=200
```

> 环境备注：本轮最初 `curl`（不加 `-4`）对 8791 返回过 `HTTP=000`，**同一时刻 Python urllib 返回 200**；后续普通 curl 也恢复 200。属本机 curl 的 IPv6/解析回退抖动，不是服务故障。上表与 D-14 证据均以 `curl -4 --noproxy '*'` 与 urllib 双份取到。

---

## 9. 汇总：看起来修了、其实没接线/接错线的地方

| 严重度 | 位置 | 现象 | 后果 |
| --- | --- | --- | --- |
| 高 | `standalone_webchat.py:884` | `_self_care_once("rest")` 落到 `else "water"` | 「她歇了一会儿」写成「我喝了点水」；2h 去重还会压掉真实喝水记忆 |
| 高 | `standalone_webchat.py:979-997` vs `life_tick.apply_self_care` | rest 在 E≤0.30 把精力 +0.30，而入睡只在 E≤0.15，且 `_auto_sleep` 是 `asleep` 唯一写者 | 48h 模拟 0 次入睡；F-09「会累会睡」在现役不成立，sleep 记忆通道永远 0 |
| 中 | `mood_prompt_core.py:580-585` vs `life_tick.derive_pad:273` | dominance 0..1 的 clamp 只作用在局部变量；提示词/面板实际读 `state["pad"]`（clamp −1..1） | 极端状态面板可打印「掌控 −0.30」，F-06 的量纲声明在权威来源未落地 |
| 中 | `standalone_webchat.py:1256-1260` | 真实仲裁决策行没有 `action` 字段（只有 mode/selected/…） | `?action=` 匹配不到决策行，summary 的「动作=」恒空；D-14 端点可用但「为什么选这个动作」读不出来 |
| 低 | `code/app/launch_with_check.py:83` + `config.json` 缺失 | chat 端口回退 8001，而 Hub 只探 8791 | 若用该启动器拉起，聊天落 8001，Hub 显示「聊天离线」 |

## 10. 结论边界

- 本报告只覆盖 2026-12-16 09:17–09:28 的快照（§0.1 的 md5）。`standalone_webchat.py` 在验证期间仍在被编辑；若 md5 再变，§6.3 的两处接线缺陷需按新行号复核（逻辑判据：`rest → water` 三元、`flip` 的 0.15/0.30 冲突）。
- 48h 疲劳/睡眠结论来自「按现役分支逻辑的隔离模拟」，不是真机等 48 小时；它与 §2.3 的解析时间、§2.6 的 care 时序三者自洽。
- 全程未修改仓库任何文件，仅本报告 `docs/verify-g-batch5-2026-12-16.md` 为新增。

