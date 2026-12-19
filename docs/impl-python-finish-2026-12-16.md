# Python 侧收口：D-19 未用接口 / D-23 测试资产倒挂
> **文档状态：historical（历史证据，非当前规范）** · 当前有效设计见 [DESIGN-INDEX.md](DESIGN-INDEX.md)

日期：2026-12-16　执行：python-finish（子代理）　工作目录：`D:\DSH-PLUGIN\Lysmor`

## 0. 约束与前置（本次严格执行）

- 未 kill 8791（鱼脑）与 51049（DSH 宿主）；未改 `runtime/fish_runtime/llm_config.json`；
- 未执行 `git reset / checkout / clean`；只 `git add` 本次改动的具体文件；未 add `data/`；
- Python 一律 `py -3`；控制台是 GBK，中文会乱码，因此所有验证以 **ASCII 标记**取证（`OK` / `FAILED` / `Ran N tests`），需要中文的部分写进 UTF-8 文件再读；
- 变异的负向对照（负控）在**隔离副本**上跑（`/tmp/d23-mutA`、`/tmp/d23-mutB`），live 树全程未被改坏（见 §3.4 的 live 完整性核对）。

## 1. D-19 未用接口审计

### 1.1 方法（可复现）

逐条按字面量 grep，范围：`code/ services/ dsh-plugin/lysmor-companion/{src,lib} desktop/ tests/ tools/ scripts/ runtime/`，排除 `__pycache__`、`node_modules`、live2d/cubism 压缩产物；
第一轮只输出 **命中文件列表**（`grep -rl`），确认「仓内除定义处是否 0 命中」；第二轮再对单个文件取行号。命令：

```bash
for ep in /api/pico_look /api/pico_probe /api/debug/clients /api/screen/watch \
          /api/voice_enroll/start /api/voice_enroll/cancel \
          /api/brain-graph /api/brain-node /api/brain-recent /api/brain-stats /api/runtime /lvb/; do
  echo "########## $ep"; grep -rln -F "$ep" $PATHS | grep -v __pycache__ | grep -v node_modules | grep -v live2d
done
```

结论：只有 `/api/runtime` 在定义文件之外还有消费者；其余条目的「仓内命中」确实只在自身 `server.py`。
**但「仓内 0 命中」不等于「没有消费者」**——Pico 那几个接口的消费者是头显里的外部安卓 App（`com.companion.window`，APK 不在本仓）。这是本次对审计结论的关键修正。

### 1.2 结论表

| 接口 | 仓内消费者 | 真实消费者（证据） | 处理 |
| --- | --- | --- | --- |
| video `POST /api/pico_look` | 无 | Pico 眼镜端 App `com.companion.window` 上传第一视角帧（`code/tools/pico_deploy.ps1:21-26` 装/授权/启动该 App；`code/video/panel_stream.py:2`「给 Pico 浮窗用」） | **保留** + 注释「对外约定接口」`code/video/server.py:3965` |
| video `GET /api/pico_probe` | 无 | 同一眼镜端 App 的省流轮询（与 pico_look 配对，见 handler docstring） | **保留** + 注释 `code/video/server.py:909` |
| video `POST /api/voice_enroll/start` | 无 | 眼镜端声纹采集：handler 自身要求 `PICO_CLIENTS` 非空（`code/video/server.py:572` 返回「PICO 没连上」503），提示音经 `_enroll_say/_enroll_prompt` 发到眼镜 | **保留** + 注释 `code/video/server.py:567` |
| video `POST /api/voice_enroll/cancel` | 无 | 同上 | **保留** + 注释 `code/video/server.py:587` |
| video `GET /api/debug/clients` | 无 | 无外部约定文档；返回**实时**连接数（不是参考数据/桩） | **保留** + 注释「对外约定接口（只读诊断）」`code/video/server.py:3592` |
| video `POST /api/screen/watch` | 无 | 无。仅转发 `SCREEN_API=127.0.0.1:8014` 的 `POST /api/watch`（`code/video/server.py:118`），而 8014 是**已退役**旧方案：`SCREEN_WATCH_ENABLED = False` + 注释「8014 屏幕观察（视觉看屏）属于旧方案，默认不再启用」（`code/video/server.py:2286`）；审计 C3 记「8014 死依赖」 | **删除**（handler + 路由），留墓碑注释 `code/video/server.py:4143` |
| hub `GET /api/brain-stats` | 无 | 无。与 `GET /api/stats`（`code/hub/server.py:762`）重复代理同一个 8006 接口 | **删除** |
| hub `GET /api/brain-recent` | 无 | 无。与 `GET /api/recent`（`:763`）重复代理 | **删除** |
| hub `GET /api/brain-graph` | 无 | 无。与 `GET /api/graph`（`:761`）重复代理 | **删除** |
| hub `GET /api/brain-node` | 无 | 无。与 `GET /api/node`（`:765`）重复代理 | **删除** |
| hub `POST /api/runtime/{action}` | **有** | hub 自带 runtime 页内联 JS：`fetch('/api/runtime/'+action)`（`code/hub/server.py:324`）+ 三个按钮 `ctrl('start'/'restart'/'stop')`（`:295-297`） | **不动**，补「有消费者」注释 `code/hub/server.py:772` |
| hub `GET /lvb/{name}` | 无（静态路由） | 无页面引用：`grep -rn 'lvb' --include=*.html --include=*.js --include=*.py` 只命中 `code/hub/server.py:713/716/776` 自身；`find . -iname '*lvb*'` 只有 `code/hub/static/lvb/`（13 个 js） | **本次不动**，见 §1.4 待决 |

删除判据（hub 那 4 条）：`code/hub/static/brain/app.js:111-113,1100` 明确用的是 `/api/graph`、`/api/stats`、`/api/recent`、`/api/node`；`/api/brain-*` 全仓 0 调用方，且是同一 upstream 的重复代理。

### 1.3 删除清单与验证

| 文件 | 删除内容 | 保留的等价路由 |
| --- | --- | --- |
| `code/video/server.py` | `async def screen_watch(...)` + `app.router.add_post("/api/screen/watch", screen_watch)` | 内部 `_screen_watch()`（唯一真正在用的实现，主动循环调用）未动 |
| `code/hub/server.py` | `api_brain_stats/api_brain_recent/api_brain_graph/api_brain_node` 4 个 handler + 4 条路由 | `/api/stats|recent|graph|node` 未动 |

真实路由表验证（不是只看文本：用 `aiohttp` 真 `build_app()` 列路由 + 对 video 做 AST 抽取）：

```text
HUB_ROUTES=['/', '/api/art', '/api/camera_source', '/api/decay', '/api/graph', '/api/life', '/api/node',
 '/api/ops', '/api/permissions', '/api/ping', '/api/recent', '/api/runtime/{action}', '/api/search',
 '/api/she', '/api/state', '/api/stats', '/api/status', '/api/ui/command', '/artimg', '/brain/',
 '/brain/{name}', '/icon.png', '/lvb/{name}', '/manifest.webmanifest', '/permissions', '/runtime',
 '/she', '/static/{name}', '/sw.js']
HUB_BRAIN_STAR_PRESENT=False
HUB_RUNTIME_PRESENT=True
HUB_GRAPH_PRESENT=True
VIDEO_SCREEN_WATCH_PRESENT=False
VIDEO_PICO_PRESENT=['/api/debug/clients', '/api/voice_enroll/start', '/api/voice_enroll/cancel', '/api/pico_probe', '/api/pico_look']
```

另：`py -3 -m py_compile code/video/server.py code/hub/server.py` → `COMPILE_OK`；两文件残留 grep 只剩内部 `_screen_watch` 与本次墓碑注释。

### 1.4 本次未动 / 待决（如实登记）

1. **`/lvb/{name}`（审计提到、但不在本次清单）**：它只是静态文件路由（`code/hub/server.py:776` → `static/lvb/`），但仓内**没有任何页面引用** `lvb`（html/js/py 全查）。删它要连带决定 13 个 js 的去留，超出本次授权，**保留并登记**。
2. **`GET /api/runtime`（无该路由）**：`dsh-plugin/lysmor-companion/src/index.js:1559` 会 `fetchJsonMsg(hub + '/api/runtime')`，但 hub 只有 `POST /api/runtime/{action}`。属既有事实，与 D-19「删不删」无关，未改动；如需修，是另一条「插件探测路径对不上」。
3. **`/api/debug/clients`** 判「保留」而不是删：它返回实时连接数（不是参考数据桩），删掉会失去现场排障眼镜/面板连接的手段。已在代码里标注它没有仓内调用方，不是假装有人用。

## 2. D-23 测试资产倒挂

### 2.1 路径核查（先证伪「旧路径」）

对 `tests/test_*.py` 共 20 个文件做 AST 字面量扫描 + `os.path.exists` 核对：只有 3 条**故意不存在**的合成夹具（`tests/test_static_safety.py:33/37/57` 的 `sub/good.txt`、`../secret.txt`、`../static_evil/x.txt`，用于越界用例）。**没有任何测试把路径写死到不存在的位置**。

4 个样例文件都已用 `__file__` 推仓库根（与 `code/tools/check_memory_sync.py:25` 同一做法），指向真实在跑的实现目录 `runtime/fish_runtime/lifekernel/`：

```text
tests/test_initiative_bridge.py:8      LK = Path(__file__).resolve().parents[1] / "runtime" / "fish_runtime" / "lifekernel"
tests/test_kernel_event_queue.py:11    同上
tests/test_outcome_tracker.py:11       同上
tests/test_standalone_llm_provider.py:10 同上（:68 另插 runtime/fish_runtime）
```

「真实路径」取证：8791 进程 `CommandLine = python.exe -X utf8 "standalone_webchat.py"`，而该脚本唯一存活副本就在 `runtime/fish_runtime/lifekernel/standalone_webchat.py`（另一份是 `runtime/fish_runtime.bak-20261214-162918/`）。

所以 D-23 的**路径项无需改动**（不为了交差去改已经正确的路径）；真正要收的是「断言与真实实现漂移」。

### 2.2 逐个模块：跑 / 看 / 改

#### (1) `tests/test_initiative_bridge.py` —— 改了

- 改前跑：`py -3 -m unittest tests.test_initiative_bridge` → `Ran 5 tests ... OK`。
- 问题（读代码取证）：5 条用例全部用手写 dict `record()` 当输入；而 `allowed_actions` 的生产调用链只有 `initiative_bridge.decide/gate`，这两个函数**全仓 0 调用**（`grep -rn 'initiative_bridge' --include=*.py .` 只命中 `proactive_state.py:55` 的 `read_decision`）。也就是说：测试绿，但它钉的是「没人调用的接口 + 手写 shape」——引擎真改了 `intents/intent_kind` 字段名，这 5 条照样绿（下面变异 A 已实测）。
- 改法（不放宽，反而加严）：新增 `test_engine_produced_record_is_gated_the_same_way`，直接调用真实引擎 `initiative_engine.evaluate()` 生成 record 再喂 `allowed_actions`，断言 `potential_action is True`、`intents == ['seek_food']`、放行 `eat`、不放行 `activity`。
- 改后跑：`Ran 6 tests ... OK`。

```text
# 改后用例的实际取值（探针，非臆测）
potential_action True
intent_kinds ['seek_food']
allowed ['eat']
```

#### (2) `tests/test_kernel_event_queue.py` —— 不改（核过，断言与现实现一致）

- 跑：`Ran 4 tests ... OK`。
- 断言 ↔ 实现：`append_event` 返回 `{"at","source","event"}`（`kernel_event_queue.py:23-27`）；半行不消费（`:43-45`）；offset > EOF 时归零（`:37-38`）；坏 JSON 直接抛（`:49-52`）。4 条断言逐条对得上。
- 审计说 `read_new` 「生产侧无消费者」→ **已过期**：现役调用点是 `standalone_webchat.py:1035`（`_keq.read_new(KERNEL_QUEUE, off)`，由 `_consume_kernel_queue` 消费），`append_event` 由 `chat_context.py:72` 调用。
- 结论：保留原断言（不放松、不删除）。

#### (3) `tests/test_outcome_tracker.py` —— 不改（核过，断言与现实现一致）

- 跑：`Ran 6 tests ... OK`。
- 断言 ↔ 实现：`mark_pending` 写 `sent_at`/`expires_at = now+600`（`outcome_tracker.py:36-37`）；`expire` 用 `now - sent > 600` 判过期（`:69`）；用例用 100s（保持 pending）/ 700s（过期）夹住该窗口，两者一致；`resolved/expired` 与 `result.status` 的日志键也对得上（`:51-53,:72-74`）。
- 审计说 `OutcomeTracker` 「无消费者」→ **已过期**：现役调用点 `standalone_webchat.py:724` 构造，`:798-825` 使用 `last_status/recent_ignored_count/enabled/mark_pending/on_user/expire`。
- 结论：保留原断言。

#### (4) `tests/test_standalone_llm_provider.py` —— 改了

- 改前跑：`Ran 10 tests ... OK`。
- 问题：`test_generic_open_source_config_resolves` 把「外部 https + 有 key」的配置送进 `resolve()` 并断言能解析，等于把 **D-16 之前的期望**（外部 https 可解析≈可用）写成契约——审计原话「等于给 D-16 上了保险」。现行行为是：`resolve()` 只做结构映射（provider/source + api_base 合法性），**能不能用由 `_usable()` 判**，外部 https 必须 `allow_external is True`（`standalone_llm.py:60`），`load_config` 也走 `_usable`（`:123`）。
- 改法：重命名为 `test_external_https_requires_consent_before_usable`，先断言无 `allow_external` 时 `_usable(cfg) is False`，补上 `allow_external=True` 后 `is True`，再断言 `resolve()` 的 id 映射。
- 注意（避免踩 placeholder 过滤）：原来用的 `https://example.invalid/v1` 会被 `_usable` 当出厂占位符跳过（`:58` 的 `"example.invalid" in base`），所以新用例改用 `https://llm.example.com/v1`，才真正测到「同意门」而不是占位符过滤。
- 改后跑：`Ran 10 tests ... OK`。

### 2.3 变异负控（证明改完仍能抓错）

负控在**隔离副本**里做（把 `runtime/fish_runtime/lifekernel/*.py` + 目标测试文件拷到 `/tmp/d23-mutA|B`），live 树不动。

**变异 A（引擎字段改名，验证 D-23 的盲区已被补上）**：把 `initiative_engine.py:284` 的 `"intent_kind": kind,` 改成 `"intent_kind_retired": kind,`

```text
$ py -3 -m unittest tests.test_initiative_bridge     # 在 /tmp/d23-mutA
..E...
ERROR: test_engine_produced_record_is_gated_the_same_way (...)
  KeyError: 'intent_kind'
Ran 6 tests in 0.002s
FAILED (errors=1)
```

读法：`..E...` = 5 条旧的手写夹具用例**仍然绿**，只有新增的真实引擎用例红——正好量化了「测试绿但断言旧契约」的盲区，以及新用例确实在承重。
还原后：`Ran 6 tests ... OK`。

**变异 B（拆掉 D-16 同意门）**：把 `standalone_llm.py:60` 的 `if base.startswith("https://") and src.get("allow_external") is True:` 改成 `if base.startswith("https://"):`

```text
$ py -3 -m unittest tests.test_standalone_llm_provider   # 在 /tmp/d23-mutB
FAIL: test_truthy_non_bool_is_not_consent (...)
FAIL: test_external_https_requires_consent_before_usable (...)
  AssertionError: True is not false : 无 allow_external 的外部 https 不可用
Ran 10 tests in 0.006s
FAILED (failures=3)
```

还原后：`Ran 10 tests ... OK`。

### 2.4 live 树完整性（变异没留在真实文件里）

```text
$ grep -n 'and src.get("allow_external") is True' runtime/fish_runtime/lifekernel/standalone_llm.py
60:        if base.startswith("https://") and src.get("allow_external") is True:

$ grep -n 'intent_kind_retired' runtime/fish_runtime/lifekernel/initiative_engine.py
LIVE_UNMUTATED
```

## 3. 全量回归

```text
$ MODS=$(ls tests/test_*.py | sed 's#/#.#g;s#\.py$##' | tr '\n' ' ')
$ py -3 -m unittest $MODS
... (略) ...
Ran 139 tests in 0.304s
OK
```

（变量是必需的：`py -3 -m unittest tests.test_*` 里的 `tests.test_*` 不是文件名，bash 不会展开，会变成 `ModuleNotFoundError: No module named 'tests.test_*'`。）

输出里的中文是 GBK 控制台乱码（如 `状态文件写入失败`、`fish_clean 缺失` 等由其他用例主动打印的提示），不影响判定；判定只看 ASCII 的 `Ran 139 tests` / `OK`。

## 4. 本次改动文件

| 文件 | 改动 |
| --- | --- |
| `code/video/server.py` | 删 `screen_watch` handler + `/api/screen/watch` 路由（留墓碑注释）；给 5 个对外/诊断接口补注释 |
| `code/hub/server.py` | 删 4 个 `api_brain_*` handler + 4 条重复路由（留墓碑注释）；给 `/api/runtime/{action}` 补「有消费者」注释 |
| `tests/test_initiative_bridge.py` | 新增真实引擎产出 record 的用例（6 条） |
| `tests/test_standalone_llm_provider.py` | 把 D-16 前的「外部 https 可解析」期望改为断言现行同意门（10 条） |
| `docs/impl-python-finish-2026-12-16.md` | 本文件 |

## 5. 剩余风险 / 未验证

1. **VERIFIED（路由层）≠ 端到端真机**：没重启 8791/51049，删路由的线上效果要等下次重启才生效（本次不重启是硬约束）。Pico 眼镜端 App 不在本仓，无法在本次环境里真机验证 `/api/pico_look` 调用链——只能证明「它不是桩、且 UI 侧 `camera_source=pico` 依赖它」。
2. `/lvb/{name}` 与 13 个 `static/lvb/*.js` 的孤儿状态已登记，未处置（需授权）。
3. `dsh-plugin` 探测 `GET /api/runtime`（无此路由）属另一条问题，未在本卡处理。