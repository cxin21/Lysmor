# 复核报告 · batch12（反刍防护 / harness 噪声 / recall.py 死依赖 / drive hint / 回归）
> **文档状态：historical（历史证据，非当前规范）** · 当前有效设计见 [DESIGN-INDEX.md](DESIGN-INDEX.md)

- 复核人：verify-batch12（独立蓝军，只读取证）
- 实机时间：2026-12-16 **11:44–11:53 +0800**（`date` 实测）。派单写「15:40–16:10」，但机器时钟、全部相关文件 mtime、`life_state.json` 的 tick 时间都落在 **11:4x**，与 batch11 报告里的窗口错位是同一现象；本报告一律按实机时间取证，不按派单窗口倒推。
- **快照漂移（重要）**：验证进行到一半（11:47:04）`memory_recall.py` 被并发修改，11:47:13 `tests/test_mood_damp.py` 从 6 条变 8 条。§1 同时给出「改前」「改后」两个口径，并以 **11:47:13 之后**的版本为最终判定对象。
- 未改源码/配置，未 kill 任何进程，未执行 `git reset/checkout/clean`，未动 `llm_config.json`；临时脚本写在 `%TEMP%`，仓库里只新增本报告。

## 总计

| # | 复核项 | 判定 | 一句话依据 |
| --- | --- | --- | --- |
| 1 | 反刍防护（memory_recall mood damp） | **PARTIAL** | 机制/None/缓存都成立，但「×0.6」已被改成 importance 感知（派单口径过期）；且现网 20 条记忆 **0 条带 mood_snapshot**，防护实际不触发 |
| 2 | harness 噪声过滤 + 清理 | **VERIFIED** | 两块都剥、先剥后用；活库 text/metadata/FTS **0 残留**；活文本 = 备份文本「只去掉噪声」逐字节相等；5 条测试 OK。残留只在历史日志 |
| 3 | recall.py 死依赖修复 | **FAILED** | `mood_recall` 确实不再 import，但替换后的 `_lk` 路径少一层 `dirname`（指向不存在的 `code\runtime\...`）→ 导入永远失败 → damp 从未生效；`--limit` 也没被解析 |
| 4 | check_memory_sync 的 drive hint | **VERIFIED** | food/water 行带上当前 hunger=0.454 / thirst=0.458；阈值 FOOD=0.70 / WATER=0.65，确实未到 → 0 条可解释；仍打 ❌ 且 rc=1，没掩盖 |
| 5 | 回归 | **VERIFIED（附一条代码时效警告）** | py 248 条 OK；node 74/74；9 端口 UP；8791 三接口 200；md5 未变；asleep/energy/loneliness + ETA 15:24；**但 8791 现役进程里的 memory_recall 是 11:47 改动前的旧版** |

---

## 1. 反刍防护（memory_recall 的 mood damp）— PARTIAL

### 1.1 current_valence（`runtime/fish_runtime/lifekernel/memory_recall.py` 32–53）

| 要求 | 实际 | 结论 |
| --- | --- | --- |
| 读不到状态返回 `None`，不假装 0 | 异常分支 `_STATE_CACHE[...]=None; return None` | ✅ |
| 60s 缓存 | 非 None 值 60s 内直接返回；**None 不缓存**，每次重读文件 | ✅（副作用：文件不可读时每调用一次都碰一次 IO） |
| 自杀式默认值 | 无；默认 data 根按 `__file__` 上三级推到仓库根 | ✅ |

我自己构造的探针（临时 DATA_DIR，不动活库）：`valence=-0.5` 写入后，再把文件改成 `+0.9` 并在 60s 内调用，返回仍是 **-0.5** → 缓存成立。无状态文件时 `current_valence()` 返回 **None**。

### 1.2 _apply_recency_importance 的单向抑制

改前（11:41–11:47 的快照，也就是派单描述的那版）：

```python
if cur_v is not None and cur_v <= _MOOD_NOW_NEG and snap_v <= _MOOD_SNAP_NEG:
    score = max(0.0, score * _MOOD_DAMP_FACTOR)   # 0.6
```

11:47:04 被改成（当前工作树，`git diff` 已取证，+4/−1）：

```python
damp = _MOOD_DAMP_FACTOR + (1.0 - _MOOD_DAMP_FACTOR) * float(importance)
# importance=1 → 1.0（完全不打折）；importance=0 → 0.6
```

⇒ **触发条件没变**（`cur_v <= -0.15` 且 `snap_v <= -0.20`），**只降不升**（没有任何正向加成分支），读不到 `cur_v` 就整段跳过；但「×0.6」现在只对 `importance=0` 成立。派单里的「→ ×0.6」「应 6 条」都不是当前事实（测试现在是 **8 条**）。

### 1.3 我自己的排序实验（最终代码，score 基准 0.8、created_at=now）

| 记忆 | 难过(-0.5) | 心情好(0.4) | 无状态 |
| --- | --- | --- | --- |
| imp=1.0 负向快照 | **1.0** | 1.0 | 1.0 |
| imp=0.7 负向快照 | 0.8448 | 0.96 | 0.96 |
| imp=0.5 负向快照 | 0.64 | 0.80 | 0.80 |
| imp=0.0 负向快照 | **0.24** | 0.40 | 0.40 |
| imp=1.0 平静快照 | 1.0 | 1.0 | 1.0 |
| imp=0.5 无快照 | 0.8 | 0.8 | 0.8 |

边界：`cur=-0.15` 会打折（`<=`），`cur=-0.149` 不打折；无快照不降权；心情好 / 无状态一律不打折。单元测试（改后 8 条）全 OK：

```
$ py -3 -X utf8 -m unittest tests.test_mood_damp -v
Ran 8 tests — OK
```

### 1.4 质疑：「×0.6 会不会把重要记忆也压掉、导致难过时想不起重要的事？」

**分两个时点回答，结论不同：**

1. **派单那一版（平摊 ×0.6）——会，而且我复现了。** 改前探针：imp=1.0 的伤心记忆 = `0.8×1.5=1.2 → clamp 1.0 → ×0.6 = 0.60`，低于 imp=0.5 的平静记忆 0.80，甚至低于 imp=0(0.4) 之上一点点——重要度 1.0 的事被「不重要但平静」的事反超。这就是你担心的「难过时想不起重要的事」，在派单版本里是真的。
2. **当前版本（11:47:04 之后）——不会完全压掉，但仍不是免疫。** `damp = 0.6 + 0.4×importance`：importance=1 → 折扣 1.0（同分并列，不再被反超）；importance=0.7 仍有 12% 折扣、0.5 有 20%。同时分数先 `clamp(0,1)`，所以高 importance 在 lexical 高时本来就会饱和，折扣对饱和项是「裸砍」——**importance 越接近 1 越安全，但不是硬豁免**。
3. **真正的问题不在系数，在「有没有素材」：活库 20 条文档中带 `mood_snapshot` 的是 0 条**（按来源：dsh_turn 3 / sleep 1 / standalone_chat 15 / video_dialog 1，**全部 `has_snap=False`**；包括 `chat-18-80496194`「我：我今天面试没过，有点难受」）。也就是说：
   - `snap_v = None` → 两个模块的 damp 分支**一次都不会进入**；`check_snapshot_coverage.py` 直接给 `近 24h 新增 5 条，带 mood_snapshot 0 条（0%）→ RESULT: GAP`。
   - 本批新增的写入点只有 `_remember_life_event`（生活事件：sleep/food/water/companion/video_call，`standalone_webchat.py` 1249–1272），而「旧伤心事」恰恰主要来自 `dsh_turn` / `standalone_chat` / `video_dialog` 三条写路——它们**不写 mood_snapshot**（`memory_consolidate.consume_dsh_turns` 的 meta 里就没有这个字段）。
   - 结论：**反刍防护目前是一段正确但空转的代码**；要让它真正管用，得把 mood_snapshot 写进会话记忆的写路，而不只是生活事件。
4. 附带口径分叉：`recall.py` 仍是固定的 `s *= 0.6`（不看 importance），`memory_recall` 已是 importance 感知——两个「同一口径」现在已经不一致。

---

## 2. harness 噪声过滤 + 清理 — VERIFIED

### 2.1 代码（`standalone_webchat.py` 513–560）

```python
_HARNESS_NOISE = (
    (re.compile(r"<system-reminder>.*?</system-reminder>", re.S), ""),
    (re.compile(r"<goal_round>.*?</goal_round>", re.S), ""),
)
```

- 两个块都处理，`re.S` 支持跨行，`sub` 不加 count → 多个块也全剥。
- `_record_dsh_turn` 里 **剥完才当「他说的话」**：`user = _strip_harness_noise(user)` 在 `USER_CONTACT` / `_outcome_on_user` / `_log_chat_appraisal` / `_kernel_notice` / 写 NDJSON 之前。落库的 `rec["user"]` 也是剥过的（所以新记录不会再带噪声）。
- `_strip_harness_noise(None)` → `''`，空输入安全。

### 2.2 库里是否还有残留

| 检查 | 结果 |
| --- | --- |
| `documents.text` 含 `system-reminder` | **0** |
| `documents.metadata` 含 `system-reminder` | **0** |
| 活库逐表 + FTS（`livingmemory_memories_fts` / `_content` / graph / atoms）含该串 | **0** |
| `documents.text` 含 `Time sampled while preparing` | **0** |

`dsh-1f8458b3b82f` 当前 text：

```
我：
她：在呀 还在呢

刚在客厅看着电视，就听见你来了 (●´ω｀●)

怎么了，想我了？
```

只剩她的话（`我：` 后面为空是原格式里的空 user 段，不是噪声）。

### 2.3 清理是不是「只删噪声、没改她的话」

拿 11:32 的备份 `backups/livingmemory_complete_20261216_113225.db`（那时还是脏的）对照：

- 备份里同一 doc 的 text 是 `我：<system-reminder>\nTime sampled…\n</system-reminder>\n她：在呀 还在呢…`；
- 我按同一条正则把噪声从备份 text 里删掉后，与活库 text **完全相等**（`live == backup-minus-noise` → **True**）；
- 她的话（`她：` 之后）两边**逐字节相同**。

⇒ 清理是**外科式**的：只删了 harness 块，没有改写/掉落她的话。

### 2.4 测试与残留风险

```
$ py -3 -X utf8 -m unittest tests.test_harness_noise -v
Ran 5 tests — OK
```

**但两个历史日志里仍有噪声，且其中一条是「活路」上游**：

| 文件 | 现状 | 是否会影响记忆 |
| --- | --- | --- |
| `data/state/dsh_turns.jsonl` 第 1 行 | 仍是脏的 `user` 原文；`dsh_turns_cursor.json` = `{"line": 3}` 已越过 → 当前不会被重放 | ⚠ `memory_consolidate.consume_dsh_turns` **读入时不再剥**；只要游标被删/回滚/换机，这条噪声会被重新写进 `documents` |
| `data/lifekernel/out/mood_event_queue.jsonl` 第 29 行 | 仍是脏的 `event.text`（2026-12-15 19:06 那次） | 只喂 valence 微调，不进记忆；但说明 `_record_dsh_turn` 之外的某条入口当时没剥 |

建议：把「剥」下沉进 `consume_dsh_turns`（读取侧再剥一次），别只依赖写入侧；顺带在测试里加一条「脏 NDJSON → 消费后 documents 不含 system-reminder」的回归。

---

## 3. recall.py 死依赖修复 — FAILED

### 3.1 做到了的部分

- 全仓 `grep -rn mood_recall --include=*.py` 只剩 **两条注释**，没有 `import mood_recall`；`find` 也确认该模块不存在。✅
- 源码改成了 `import memory_recall as _mr; cur = _mr.current_valence()`，阈值写的是 `float(cur) <= -0.15 and float(sv) <= -0.20`。✅（文本上）
- 实跑正常出结果：

```
$ py -3 -X utf8 code/tools/recall.py "面试" --limit 2
# 你记得的最近的事…
- [2026-12-14] 我：我今天面试没过，有点难受
- [2026-12-16] 我睡着了
…（共 5 条）
```

### 3.2 但 damp 是死的（根因：路径少一层 dirname）

`recall.py` 132–141：

```python
_lk = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
                   "runtime", "fish_runtime", "lifekernel")
```

两级 `dirname` 只到 `code\`，拼出来是 **`D:\DSH-PLUGIN\Lysmor\code\runtime\fish_runtime\lifekernel`（不存在）**；正确应是三级到仓库根 → `…\runtime\fish_runtime\lifekernel`。

我实测：`os.path.isdir(computed) = False`，`3-dirname` 版本 = `True`。于是 `import memory_recall` 抛 ImportError → `except: cur = None` → **damp 分支永不执行**。

### 3.3 A/B 因果证明（同一临时库、同一 `valence=-0.5`、同一查询「面试」）

```
A) 按现状（sys.path 不含 lifekernel）：
   [12-16] 我：面试没过，很难受（重要）     ← 伤心的在前
   [12-15] 我：面试挺平静（不重要）
   memory_recall 是否被导入：False
B) 把正确的 lifekernel 加进 sys.path 后：
   [12-15] 我：面试挺平静（不重要）         ← 平静的在前（damp 生效）
   [12-16] 我：面试没过，很难受（重要）
```

⇒ 死依赖从 `mood_recall` 换成了 `memory_recall`，但**新依赖同样导不进来**，反刍防护在这条「空间/视频/主动消息」读路上依旧是 no-op。

### 3.4 另外两点

- `--limit 2` 没有被解析：`__main__` 只取 `sys.argv[1]`，然后 `context(limit=5, query=q)` → 我实跑输出 **5 条**。派单要求「--limit 2」，实际不生效（不影响「能正常输出」，但影响「按 2 条看」）。
- `recall.py` 的 damp 是 `s *= 0.6` 平摊，不读 importance，也与 `memory_recall` 改后的 importance 感知口径**不一致**。

---

## 4. check_memory_sync 的 drive hint — VERIFIED

实跑（`rc=1`，两条 ❌ 仍在）：

```
$ py -3 -X utf8 code/tools/check_memory_sync.py ; echo $?
  ❌ 通道 food    0 条，最新 #0「」  ｜ 当前 hunger=0.454（触发意图 seek_food 需过门槛）
  ❌ 通道 water   0 条，最新 #0「」  ｜ 当前 thirst=0.458（触发意图 seek_water 需过门槛）
  ✅ 通道 sleep   1 条，最新 #20「我睡着了」  ｜ 当前 energy=0.435（触发意图 rest 需过门槛）
…
有 2 条没过 ❌
1
```

阈值我按源码核了（`initiative_engine.py` 68–69）：`WATER_THRESHOLD = 0.65`、`FOOD_THRESHOLD = 0.70`；当前 **hunger 0.454 << 0.70**、**thirst 0.458 << 0.65**，所以「0 条」是**真的没到阈值**，不是链断了。

判断：**是「让 0 条可解读」，不是掩盖**——
1. 它没有把 ❌ 改成 ✅，也没有改 `fails`/`rc`，问题仍以红色+非零退出暴露；
2. 它把「为什么是 0」所需的当前值打出来了（hunger/thirst/energy），能和源码阈值对上；
3. 真正的掩盖是「0 条也报绿」，这里没有。

两点保留意见：
- hint **没有打印阈值数字**（只说「需过门槛」），单看输出仍无法自证 0.454 是「远低于」还是「差一点」；建议把 `0.70/0.65` 一并打出。
- 因为 `hunger/thirst` 长期在 0.45 附近（离 0.70 很远），这两条会**永远 ❌** → 体检长期带两条固定红，真正的故障反而容易被「又是那两条」稀释。建议改成：低于阈值时 `⏭`（不计 fails），只有「已到阈值仍 0 条」才 ❌。

---

## 5. 回归 — VERIFIED（附「现役代码时效」警告）

| 项 | 命令 / 取证 | 结果 |
| --- | --- | --- |
| Python 单测 | `py -3 -X utf8 -m unittest discover -s tests` | **Ran 248 tests — OK**（11:49 末次；首跑 246，因验证期间又新增了测试） |
| Node 构建 | `cd dsh-plugin/lysmor-companion && node build.mjs` | `built lib/`，rc=0 |
| Node 测试 | 同上目录 `node --test tests/` | **tests 74 / pass 74 / fail 0**（26.7s） |
| 9 端口 | 8002/8003/8005/8006/8007/8009/8010/9455/8791 | **全部 UP**（PID 分别 49112/85368/7016/69740/75780/15528/86808/59716/80244，启动 11:43:17–11:43:24） |
| 各服务根路径 | GET `/` | 8002/8003/8005/8006/8007/8009/8791/9455 → **200**；8010 → **404**（batch11 记录为设计如此） |
| 8791 三接口 | `/api/system-alert`、`/api/proactive-status`、`/api/push` | **200 / 200 / 200**；顺带 `/api/field-audit` 200（total=180）、`POST /api/recall` 200 |
| `llm_config.json` | `md5sum runtime/fish_runtime/llm_config.json` | `08e7a751fa667b668af56ad14c76d82d`，与 batch10/11 基线**一致**，未改 |
| 现役状态 | `data/lifekernel/state/life_state.json`（11:49:24 仍在 tick） | `asleep=true`、`energy=0.4392`、`loneliness=0.2594`、`valence=-0.2710` |
| 醒来 ETA | 阈值 `energy>=0.85`、恢复 `0.115/h` | `(0.85-0.4392)/0.115 = 3.57h` → 以 11:50 为基准 **约 15:24**（每 tick 重算；`sleep_started_at=0` 仍是旧代码留下的空档，batch11 已记） |

### 5.1 现役跑的是不是最新代码？——**一半是**

| 文件 | mtime | 8791 PID 80244 启动 | 结论 |
| --- | --- | --- | --- |
| `standalone_webchat.py` | 11:42:31 | 11:43:24 | ✅ 进程晚于文件 → 现役加载的是最新主程序 |
| `memory_recall.py` | **11:47:04** | 11:43:24 | ❌ 进程启动**早于**文件改动；`standalone_webchat.py` 第 47 行是 **模块级** `from memory_recall import HybridMemoryProvider` → 现役内存里仍是**改前那版（平摊 ×0.6）** |
| `code/tools/recall.py` | 11:42:01 | —（命令行工具，每次新进程） | 每次调用都读最新文件 |
| `code/tools/check_memory_sync.py` | 11:44:27 | —（命令行工具） | 同上 |

⇒ 现役 8791 **主程序**是最新；但**反刍防护的新版（importance 感知）尚未生效**，要等下一次重启才会被加载。这也是为什么 §1 的最终判定以「工作树」为准、却在「现役行为」上标注旧版。

### 5.2 派单命令的字面问题

`node build.mjs && node --test tests/` **在仓库根跑不通**（仓库根没有 `build.mjs`，报 `MODULE_NOT_FOUND`）；必须在 `dsh-plugin/lysmor-companion/` 下跑。我按正确目录跑出 74/74。建议把派单命令写成带 `cd` 的形式，避免下一棒复验时误判成「构建坏了」。

---

## 6. 我做 / 没做什么

- 只新增本报告 `docs/verify-g-batch12-2026-12-16.md`；临时探针脚本全部写在 `%TEMP%`，未在仓库留文件。
- 未改源码/配置/`llm_config.json`，未 kill/重启任何服务，未执行 `git reset/checkout/clean`，未写入活库（全部 `mode=ro` 或临时 DATA_DIR）。
- 所有「构造实验」都在 `%TEMP%` 的临时 SQLite + 临时 `LYSMOR_DATA_DIR` 里做，不碰 `data/livingmemory/livingmemory.db`。

## 7. 建议（按优先级）

1. **P1（recall.py）**：`_lk` 改成三级 `dirname`（或用 `Path(__file__).resolve().parents[2]`），并补一条「sad mood 下平静记忆排到伤心记忆前」的回归——否则这条读路的反刍防护永远是 no-op。
2. **P1（现役时效）**：`memory_recall.py` 改完要重启 8791，否则线上跑的还是平摊 ×0.6 的旧 damp；顺带把 `sleep_started_at=0` 的空档在下次自然入睡时验证掉。
3. **P1（mood_snapshot 覆盖面）**：现在只有 `_remember_life_event` 写快照，活库 0/20 带快照。要让反刍防护对「旧伤心事」真起作用，`dsh_turn` / `standalone_chat` / `video_dialog` 三条写路也要带 `mood_snapshot.valence`；否则 `check_snapshot_coverage.py` 会一直 GAP。
4. **P2（噪声防回灌）**：`consume_dsh_turns` 读取侧再剥一次；清掉/忽略 `dsh_turns.jsonl` 第 1 行与 `mood_event_queue.jsonl` 第 29 行的历史噪声。
5. **P2（体检红噪声）**：drive hint 打出阈值数字；低于阈值时用 `⏭` 而不是 ❌，让 `check_memory_sync` 的红点重新有意义。
6. **P3（口径统一）**：`recall.py` 的 damp 与 `memory_recall` 对齐（含 importance 感知），并把派单里的「×0.6」「6 条」更新为「importance 感知 / 8 条」。
