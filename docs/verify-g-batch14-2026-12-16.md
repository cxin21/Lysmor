# 复核报告 · batch14（全仓 `json.load(open())` 收口）
> **文档状态：historical（历史证据，非当前规范）** · 当前有效设计见 [DESIGN-INDEX.md](DESIGN-INDEX.md)

- 复核人：verify-batch14（独立蓝军，只读取证）
- 实机时间：2026-12-16 **12:05–12:12 +0800**（`date` 实测 12:05:14；收尾 12:11:22）
- 改动面：`code/tools/jsonio.py`（12:02:31）+ 10 个调用方（mtime 见 §4.5）
- 未改源码/配置/`llm_config.json`/tests/活库，未 kill/重启任何进程，未执行 `git reset/checkout/clean`；临时探针全部写在 `%TEMP%`，仓库里只新增本报告。
- ⚠️ **复验期间代码仍在变**：`runtime/fish_seed.py` 于 **12:07:34** 被并发修改（§1.4 时间线），本报告按 12:11:22 的最终状态判定，并保留改动前后证据。

## 总计

| # | 复核项 | 判定 | 一句话依据 |
| --- | --- | --- | --- |
| 1 | 替换正确性 | **PARTIAL** | `grep` 只剩 jsonio docstring；3 个抽样点都是 `read_json` 且 try/except 原样；但 `code/video/server.py:859` 调了**未定义**的 `_read_json`（潜伏 P1），`fish_seed.py` 的 utf-8-sig 复验中曾被改坏、12:07:34 已被并发修正 |
| 2 | import 路径 | **PARTIAL** | hub / fish_seed / companion_brain 三处 `__file__` 层数与目录名**全部正确**；`check_voice.py` / `enroll_voice.py` 引 `jsonio` 却只把 `code/lab/voice` 加进 sys.path，**任意 cwd 下必 ModuleNotFoundError: jsonio**（P2） |
| 3 | 运行时 | **VERIFIED** | 9 端口全 UP；8003 `/api/mood`、8009 `/api/state`、8007 `/api/house`、8791 `/api/system-alert` 均 200；现役日志 0 条 jsonio/ModuleNotFoundError |
| 4 | 回归 | **VERIFIED** | py **253 条 OK**；node **74/74**；`llm_config` md5 未变；asleep/energy/loneliness+ETA 对得上；9 个现役进程 12:04:24–31 启动，晚于各自业务文件 mtime |

---

## 1. 替换正确性 — PARTIAL

### 1.1 全仓收口计数

```
$ grep -rn "json.load(open(" --include=*.py runtime code
code/tools/jsonio.py:4:为什么要有它（2026-12-16）：全仓有很多 `json.load(open(path, encoding="utf-8"))` 写法——
```

`runtime` + `code` 里**只剩这 1 处 docstring 说明文字**，无真实调用残留 ✅。范围外仍有旧写法：`configure.py:445`、`setup/server.py` 5 处（不在本批范围，供后续收口参考）。

### 1.2 三处抽样（逐项核对 ① `read_json` ② 语义 ③ 编码/参数）

| 抽样点 | 现状 | 判定 |
| --- | --- | --- |
| `code/video/server.py:1403`（MOOD_STATE） | `st = read_json(MOOD_STATE)`，仍在原 `try/except` 内；原 `json.load(open(MOOD_STATE, encoding="utf-8"))` → 默认 `utf-8`，**一致** | ✅ |
| `code/hub/server.py:165`（STATE） | `d = read_json(STATE)`，仍在原 `try/except Exception: d = {}` 内；编码一致 | ✅（另见 §1.6 的新增 LIFE_STATE 兜底） |
| `code/tools/check_memory_sync.py:145-146`（PEND/STAT） | `pend = read_json(PEND) if os.path.exists(PEND) else []`、`stt = read_json(STAT) if os.path.exists(STAT) else {}` —— **两处 `if os.path.exists` 都在，没被误删** | ✅ |

`jsonio.read_json` 本身语义用临时文件实测（`%TEMP%/bom_probe.py`）：

```
None JSONDecodeError Unexpected UTF-8 BOM (decode using utf-8-sig)
utf-8-sig {'k': 1}
missing: FileNotFoundError
```

→ `read_json` 缺文件**照样抛 FileNotFoundError**，不返回假数据；只有调用方原有的 `try/except` 或 `if os.path.exists` 才会兜底（与替换前一致）。

### 1.3 `check_memory_sync.py` 语义变化（属派单认可的写法，记录边界）

相对 HEAD，这段多了「两个队列文件都不存在 → 记零积压」的外层分支：

```python
if not os.path.exists(PEND) and not os.path.exists(STAT):
    check("队列文件可读", True, "尚未产生队列文件（零积压）")
else:
    try:
        pend = read_json(PEND) if os.path.exists(PEND) else []
        stt = read_json(STAT) if os.path.exists(STAT) else {}
```

- 派单要求的 `if os.path.exists(...) else []` **在**；缺文件不再判 ❌，与派单口径一致。
- 实跑（cwd=TEMP、绝对路径）：`=== 4) 写队列 === ✅ 队列不积压 0 条 / ✅ 没有丢件/失败 / ✅ 没有卡住的残留`。
- 该工具另有 2 条 ❌（`通道 food / water 0 条`）——是活库数据现状，与 jsonio 替换无关，批次前即红。

### 1.4 编码审计（重点：utf-8-sig 必须保留）

逐条比对 17 处替换的旧参数：16 处原本是 `encoding="utf-8"`，换成 `read_json` 默认 `utf-8` **一致**；唯一 `utf-8-sig` 在 `runtime/fish_seed.py:232`，出现过程：

| 时间 | 证据 | 状态 |
| --- | --- | --- |
| ~12:06（首次读取） | `git diff HEAD` 显示 `-    fields = json.load(open(args.input, encoding="utf-8-sig"))` / `+    fields = read_json(args.input)` | ❌ **编码丢失**（BOM 文件会 `JSONDecodeError`，实测 `read_json` 默认 utf-8 读 BOM 失败） |
| 12:07:34（文件 mtime） | 被并发修改 | — |
| 12:08:08（复查） | `fields = read_json(args.input, encoding="utf-8-sig")   # 原样保留 utf-8-sig（BOM 文件）` | ✅ **已修正** |

→ **最终状态正确**；但必须记下：这条曾真实坏过，是「编码没跟过去」的典型，建议以后替换时强制带原 encoding。

### 1.5 ❌ P1 缺陷：`code/video/server.py:859` 调用未定义的 `_read_json`

```python
# persona_base()，mode==signed 分支
        import json as _json
        _blk = _read_json(os.path.join(_DATA_DIR, "state", "persona", "blocks.json"))
        _skip = {"b02_temper"}
        _text = "".join(b["video"] for b in _blk["blocks"] if b["id"] not in _skip)
    except Exception:  # noqa: BLE001
        return PERSONA
```

- 全文件 `grep -n '_read_json' code/video/server.py` → **只有 859 这一处**；模块内没有定义、没有 import、没有 `import *`。全局名不存在 → 该行必 `NameError`。
- 用临时探针（`%TEMP%/video_readjson_probe.py`，不碰生产数据）实证：

```
has global _read_json: False
baseline persona_base() -> '你是一个温柔、可靠的 AI 伴侣，用中文简洁地回答。'   # blocks 被吞，退回 PERSONA
after injecting _read_json -> 'ZZZ-BLOCK-TEXT'                                # 补上 helper 就正常
```

- **影响**：`observer_gate.json` 为 `signed` 时，`blocks.json` 的人格分段会**静默失效**（异常被 `except Exception` 吞掉，日志都不打），视频端退回默认 PERSONA。当前 `data/state/persona/observer_gate.json` 与 `blocks.json` **都不存在**（gate 默认 `{"mode": "off"}`），所以现役是**潜伏**、未触发；一旦有人开启 signed，就会静默降级。
- **修法**：`_read_json` → `read_json`（`jsonio` 已 import），或补一个模块级 helper；顺手删掉 853 行那条已无用的 `import json as _json`。

### 1.6 语义提示（不是本批 jsonio 的错，但会改变行为）

`hub.her_state()` 在 `STATE` 缺失/空时新增了 `read_json(LIFE_STATE)` 兜底：

```python
    try:
        d = read_json(STATE)
    except Exception:
        d = {}
    if not isinstance(d, dict) or not d:
        try:
            d = read_json(LIFE_STATE)
        except Exception:
            return {}
```

HEAD 版本是 `STATE` 一读不到就 `return {}`。改动后 `/api/state` 在 `mood_state.json` 空档时会改读 `life_state.json` —— 这是「状态源迁移」的既定修法（探针脚本 `%TEMP%/lysmor_patch_mood.py` 里就是同一段），**不是 read_json 引入的语义漂移**；只是提醒：`hub` 的「缺文件」行为本来就被原 try/except 吞，不能拿「必须抛 FileNotFoundError」去要求它。

---

## 2. import 路径（关键风险）— PARTIAL

### 2.1 方法

每个文件起独立子进程，**cwd = `%TEMP%`**，`PYTHONPATH` 清空，`PYTHONDONTWRITEBYTECODE=1`，用 `importlib.util.spec_from_file_location` 加载绝对路径；两种模式：

- `script`：先把文件自己所在目录插进 `sys.path`（等价 `python 文件.py` / 测试里的做法）
- `bare`：完全不插路径（裸按绝对路径加载）

### 2.2 结果（10/10 逐个）

| 文件 | script 模式 | bare 模式 | 判断 |
| --- | --- | --- | --- |
| `code/houseviz/server.py` | PASS | PASS | 自带 `code/tools` 入 sys.path |
| `code/hub/server.py` | PASS | PASS | ✅ 补丁正确（见 2.3） |
| `code/lab/memory_brain/companion_brain.py` | PASS | PASS | ✅ 补丁正确（见 2.3） |
| `code/lab/voice/check_voice.py` | FAIL（librosa 环境缺失） | FAIL（jsonio） | ❌ **路径缺陷**（见 2.4） |
| `code/lab/voice/enroll_voice.py` | FAIL（librosa 环境缺失） | FAIL（jsonio） | ❌ **路径缺陷**（见 2.4） |
| `code/tools/check_memory_sync.py` | PASS（脚本方式，见 2.5） | FAIL（jsonio） | 依赖「脚本目录」语义 |
| `code/tools/nails.py` | PASS | FAIL（jsonio） | 同上，正常脚本调用 OK |
| `code/tools/recall.py` | PASS | FAIL（jsonio） | 同上，正常脚本调用 OK |
| `code/video/server.py` | PASS | FAIL（`paths`，先于 jsonio，属既有结构） | 自带 `code/tools` 入 sys.path |
| `runtime/fish_seed.py` | PASS | PASS | ✅ 补丁正确（见 2.3） |

### 2.3 派单点名的三处 `__file__` 推路径：层数 / 目录名都对

| 文件 | 代码 | 推算结果 | 判定 |
| --- | --- | --- | --- |
| `code/hub/server.py:28-30` | `dirname(dirname(abspath(__file__))) + "tools"` | `code/hub/server.py → code/hub → code` + `tools` = **code/tools** | ✅ |
| `runtime/fish_seed.py:23-26` | `dirname(dirname(abspath(__file__))) + "code" + "tools"` | `runtime/fish_seed.py → runtime → <repo>` + `code/tools` = **code/tools** | ✅ |
| `code/lab/memory_brain/companion_brain.py:16-19` | 3 层 dirname + `"tools"` | `.../code/lab/memory_brain/companion_brain.py → memory_brain → lab → code` + `tools` = **code/tools** | ✅ |

`companion_brain` 的 `ROOT` 用 4 层 dirname（`→ .../code → <repo>`），`DATA_DIR` 推 `<repo>/data`，也正确；`DB` 实测为绝对路径且存在（`test_memory_brain_cleanup.py` 的子进程用例覆盖同一路径）。

### 2.4 ❌ P2 缺陷：两个声纹 CLI 引了 `jsonio` 却没加 `code/tools`

`check_voice.py` / `enroll_voice.py` 只做了：

```python
HERE = os.path.dirname(os.path.abspath(__file__))   # code/lab/voice
sys.path.insert(0, HERE)
from speaker_lib import SpeakerEncoder, cosine
from jsonio import read_json
```

`jsonio.py` 在 `code/tools`，**不在 `code/lab/voice`**；两个文件都没有把 `code/tools` 加进 sys.path，也没有任何 launcher 为它们设 `PYTHONPATH`（全仓 `grep` 无 check_voice/enroll_voice 的调用点）。实证：

```
$ cd %TEMP% && py -3 -X utf8 -c "import sys; sys.path.insert(0, r'D:/DSH-PLUGIN/Lysmor/code/lab/voice'); import jsonio"
ModuleNotFoundError: No module named 'jsonio'
$ ls code/lab/voice/jsonio.py
No such file or directory
```

→ 即使把 librosa/onnxruntime 装齐，正常执行 `py code/lab/voice/check_voice.py`（sys.path[0]=该目录）仍会在 `from jsonio import read_json` 处失败。**修法**：照 `companion_brain` 的写法，按 `__file__` 上推两级到 `code` 再拼 `tools`。这两个是 CLI（不影响常驻服务），故定 P2。

### 2.5 `nails/recall/check_memory_sync` 的边界（可接受，但要写清）

三者与 `jsonio.py` **同目录**，没有额外路径引导：

- `py code/tools/nails.py`、`py code/tools/recall.py`、`py code/tools/check_memory_sync.py`（从任意 cwd 以脚本运行）→ sys.path[0] 就是 `code/tools`，**通过**；`check_memory_sync` 已实测能从 TEMP 跑通。
- 其它模块先 `sys.path.insert(0, .../code/tools)` 再 import 它们 → **通过**。
- 只有「裸按文件路径 spec 加载、且不把同目录放上 sys.path」才会 `ModuleNotFoundError` —— 这不是项目现有调用方式，记录为边界，不算缺陷。

---

## 3. 运行时 — VERIFIED

### 3.1 九端口（沿用 batch13 基线：8002/8003/8005/8006/8007/8009/8010/9455/8791）

| 端口 | PID | 启动 | 服务 | 根路径 |
| --- | --- | --- | --- | --- |
| 8002 | 86124 | 12:04:24 | gallery_server | 200 |
| 8003 | 57756 | 12:04:29 | video server | 200 |
| 8005 | 67232 | 12:04:24 | lifeviz | 200 |
| 8006 | 40356 | 12:04:25 | brainviz | 200 |
| 8007 | 88056 | 12:04:26 | houseviz | 200 |
| 8009 | 59172 | 12:04:27 | hub | 200 |
| 8010 | 60464 | 12:04:28 | hands | 404（既有设计，batch11 已记） |
| 9455 | 18896 | 12:04:30 | host_server | 200 |
| 8791 | 63084 | 12:04:31 | standalone_webchat | 200 |

→ **9/9 UP**。（8001 不在 batch13 的九端口基线里，本次也未监听；不是本批引入的回归。）

### 3.2 接口

| URL | 状态 |
| --- | --- |
| `http://127.0.0.1:8003/api/mood` | **200** |
| `http://127.0.0.1:8009/api/state` | **200** |
| `http://127.0.0.1:8007/api/house` | **200** |
| `http://127.0.0.1:8005/api/state` | **200**（附带核对） |
| `http://127.0.0.1:8791/api/system-alert` | **200**（`{"active": false, "status": "ok"}`） |
| `http://127.0.0.1:8791/api/proactive-status` / `/api/push` | **200 / 200**（沿用 batch13 三接口口径） |

### 3.3 日志

```
$ grep -rn 'jsonio\|ModuleNotFoundError' .logs data/logs | grep -v dsh-web
（0 条与 jsonio 相关）
```

- 现役 8003（`.logs/video.log`）、8009（`.logs/hub.log`）、8007（`.logs/houseviz.log`）、8791（`.logs/fish.log`）**均无** `ModuleNotFoundError: jsonio` / `ImportError`。
- 既有无关噪声（批次前就在）：`faster_whisper` 缺失、`edge-tts 未安装` 兜底 piper、`[日记] loop 异常: 'api_key'`、`.logs/dsh-web-*.log` 的 `@tdb/agemem-dsh` 插件缺失。它们不是本批引入，但 `'api_key'` 与「日记」持续刷，建议另开卡。

---

## 4. 回归 — VERIFIED

| 项 | 命令 | 结果 |
| --- | --- | --- |
| Python 单测 | `py -3 -X utf8 -m unittest discover -s tests` | **Ran 253 tests — OK**（exit 0） |
| Node 测试 | `cd dsh-plugin/lysmor-companion && node --test tests/` | **tests 74 / pass 74 / fail 0**（27.4s） |
| `llm_config.json` | `md5sum runtime/fish_runtime/llm_config.json` | `08e7a751fa667b668af56ad14c76d82d`，与 batch10–13 基线**一致** |
| 现役状态 | `data/lifekernel/state/life_state.json`（12:09:01 tick） | `asleep=true`、`energy=0.4768`、`loneliness=0.2725`、`valence=-1.0` |
| 醒来 ETA | 阈值 `energy>=0.85`、`SLEEP_RECOVER_PER_HOUR=0.115`（`life_tick.py:48`） | `(0.85-0.4768)/0.115 = 3.25h` → **约 15:23** |

### 4.5 现役进程启动时间 vs mtime

现役 9 个 python 进程 **12:04:24–12:04:31** 启动；本批文件 mtime：

| 文件 | mtime | 对应现役 | 结论 |
| --- | --- | --- | --- |
| `code/video/server.py` | 12:02:40 | 8003 于 12:04:29 | ✅ 跑的是新版（含 §1.5 的 `_read_json` bug） |
| `code/hub/server.py` | 12:03:03 | 8009 于 12:04:27 | ✅ 新版 |
| `code/lab/memory_brain/companion_brain.py` | 12:04:10 | 相关服务 12:04:25+ | ✅ 新版 |
| `code/houseviz/server.py` | 12:02:40 | 8007 于 12:04:26 | ✅ 新版 |
| `code/tools/jsonio.py` | 12:02:31 | 被上述服务 import | ✅ 新版 |
| `code/tools/check_memory_sync.py` / `nails.py` / `recall.py` | 12:02:40 | 工具/被服务按需 import | ✅ 新版 |
| `code/lab/voice/check_voice.py` / `enroll_voice.py` | 12:02:40 | CLI，无常驻 | — 不适用 |
| `runtime/fish_seed.py` | **12:07:34** | **无现役进程 import 它**（`grep -rn 'import fish_seed'` 为 0；纯 CLI 种子生成器） | ⚠️ 晚于服务启动，但不影响现役 |

---

## 5. 我做 / 没做什么

- 只新增本报告；探针写在 `%TEMP%/verify_imports.py`、`bom_probe.py`、`mood_probe*.py`、`eta_probe.py`、`video_readjson_probe.py`，仓库无残留。
- 未改源码/配置/`llm_config.json`/tests/活库；未 kill/重启进程；未 `git reset/checkout/clean`。
- 未验证「signed 模式端到端」：生产 `observer_gate.json`/`blocks.json` 都不存在，故 §1.5 用临时目录 + 注入 helper 做对照，不搬生产配置。

## 6. 建议（按优先级）

1. **P1**：`code/video/server.py:859` 的 `_read_json` 改回 `read_json`（或补模块级 helper）；顺手删掉已无用的 `import json as _json`；建议补一条 signed/blocks 的用例，否则 Signed 一开就静默退回默认人格。
2. **P2**：`code/lab/voice/check_voice.py` / `enroll_voice.py` 照 `companion_brain` 的写法把 `code/tools` 按 `__file__` 推入 sys.path；否则两工具在任何 cwd 下都 import 失败。
3. **P3**：`fish_seed.py` 的 encoding 已由并发修改补成 `utf-8-sig`（12:07:34），建议把「替换必须带原 encoding」写进后续收口清单，避免同类再犯。
4. **P3**：`nails/recall/check_memory_sync` 若希望支持「裸路径 import」，可统一按 `__file__` 推 `code/tools`；当前脚本方式已够用，可不改。
5. **P3（范围外）**：`configure.py:445`、`setup/server.py`（5 处）仍是 `json.load(open(...))`，建议下一批统一收口。

## 7. 未决疑点

- `runtime/fish_seed.py` 在 12:07:34 被**谁**改、是否还有后续动作未知；若再改，编码回归结论要按新版本重跑。
- `code/video/server.py` 的 `_read_json` 缺陷是**潜伏**还是已有人在 signed 环境踩到，取决于生产是否曾开过 signed；当前数据目录无 `observer_gate.json`/`blocks.json`，无法从现场证明「曾被触发」。
- `check_memory_sync` 的 2 条 ❌（food/water 通道 0 条）是活库现状，与本批无关，未在本报告展开。