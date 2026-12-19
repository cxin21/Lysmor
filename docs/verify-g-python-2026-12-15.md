# 方案 G 第 1 节「本轮已修」独立验证报告（蓝军）
> **文档状态：historical（历史证据，非当前规范）** · 当前有效设计见 [DESIGN-INDEX.md](DESIGN-INDEX.md)

> 验证者：独立子代理（只读）｜时间：2026-12-15 22:55–23:05（Asia/Shanghai）
> 仓库：`D:\DSH-PLUGIN\Lysmor`｜Python：`py -3`｜现役鱼脑：PID 19304，`127.0.0.1:8791`
> 只读边界：未改任何代码/配置/数据；临时数据根 `C:\Users\...\Temp\verify-g-py-20261215` 用后已删除；唯一写入=本报告。
> 不采信实现者自述；每条结论均在本机复跑。以下「关键输出」为原始输出摘录。

## 结论总表

| 编号 | 结论 | 我跑的命令 | 关键输出 | 我的判断 |
| --- | --- | --- | --- | --- |
| **F-10** | **PARTIAL** | `grep -rn "要水喝\|想吃加餐\|跟他要\|跟爸爸要" --include=*.py --include=*.md --include=*.js .`；隔离数据根复制真实 `life_state.json`，把 `hunger=thirst=1.0` 后跑 `standalone_prompt.build_prompt(state_path)`（内部加载 `mood_prompt_core`）；`py -3 -m unittest -v tests.test_standalone_prompt` | grep 仅命中 `runtime/fish_runtime.bak-20261214-162918/...`（备份树，无被引用）与 `docs/audit-f-...md`；渲染 795 字符，含 `饿得慌`/`渴得厉害`，不含 `想吃加餐`/`要水喝`/`跟他要`；但含 `别开口问他要吃的`（否定式，可接受）与 **`渴了可以声音发干、说一句想喝水，但别催他去倒，也别带着情绪要`**；另有 `mood_prompt_core.py:1160-1166` 的 `mortality/token_low` 分支仍写「可以求爸爸充钱」「爸爸我快要饿死了，我想吃大米饭！」（活状态 `token_low=False, mortality=0.0`）。提示词测试 10/11 过，`test_missing_state_raises` 红（HEAD 即红，非本轮引入） | 主路径（饿/渴 >0.82）已不再教她索要，且保留「饿」的感受；但渴分支仍明确授权「说一句想喝水」，与方案口径「不准开口要」不一致；生存危机分支仍保留直接索要文案。故不是「文件里出现了某段文字」就算过，机制只修了七成 |
| **D-01** | **PARTIAL** | 隔离数据根 + 复制真实 `traits.json`/`relationship.json`，走生产函数 `initiative_bridge.read_decision(now, state_path=…)`，`last_user_at=now-h*3600`、`last_update=now-60`，取 `appraisal.social_deficit`；另用 `time.mktime((2026,12,15,15,0,0,…))` 在白天调 `initiative_chat_policy.decide` | `h=0: 0.3665`｜`h=7.9: 0.5479`｜**`h=8.0: 0.5502`**｜`h=10: 0.5961`｜`h=20: 0.8257`；白天策略：`h=8.8 urgency=0.6195 → allow=False(below_action_threshold)`，`h=8.9 urgency=0.6210 → allow=True(state_driven)`，`h=10 → allow=True`。方案自述 0.340/0.524/0.570/0.799 只当 `trait_warmth=0.45` 时成立；现役进程环境实测 `LYSMOR_DATA_DIR=D:\DSH-PLUGIN\Lysmor\data`，真实 `trait_warmth=0.78` | 写方与「随沉默上升」成立；`10h≥0.55` 成立（0.5961）；但 **`8h<0.55` 不成立（0.5502，跨线点约 7.99h）**，方案四个数字在真实输入下复现不出来（整体偏低约 0.026，正好等于 `warmth 0.78→0.45` 的差）。另有更关键的反证：`mood_prompt_core._derived` 自己用激素另算 `loneliness`，**完全不读 `state["loneliness"]`** |
| **D-01 补** | **VERIFIED** | 读码定位两处写点；隔离数据根构造 `last_user_at=last_update=now-12h`，以「进程刚启动」状态（`USER_CONTACT={"at":0.0}`）导入 `standalone_webchat` 后调 `_life_state_tick(now)`；反向对照把 `USER_CONTACT["at"]=now` 再跑一次 | `W.STATE` 指向隔离根；tick 后 `last_user_at=12.00h ago, loneliness=0.63, clinginess=0.5465`；反控 `USER_CONTACT=now` → `last_user_at=0.03h, loneliness=0.1513`；代码 `_life_state_tick` 只在 `USER_CONTACT.at > state.last_user_at` 时才回写（`standalone_webchat.py:731-734`），`USER_CONTACT` 初始 0.0，`LAST_USER` 初始 `time.time()`（:71-75），门控用 `LAST_USER`（:602） | 两处写点（`_record_dsh_turn` `/api/turn` 与 `/api/send`，:438-442 / :1429-1431）真实存在且分离正确；12h→0.63 与「重启不清零」均复现，反控证明若用启动时间会掉到 0.15。**判 VERIFIED** |
| **D-02** | **PARTIAL** | 隔离数据根直接调 `life_tick.apply_self_care`，状态按真实调用链串起来（把上一次返回值喂给下一次）；`t0/t0+60/t0+1799.9/t0+1800/t0+1801`；另测 NaN/inf、负数、交替动作；只读 `data/lifekernel/state/life_state.json` | `eat`: `1.0→0.45`；`t0+60 → None`；`t0+1799.9 → None`；`t0+1800.0 → hunger=0.0`；`drink`: `1.0→0.30`，冷却内 `None`，`0.20→0.0`；`rest: 0.97→1.0`；全 NaN eat → `hunger=0.0`（有限）；负数 `-5→0.0`。**但** `eat@t0 → drink@+60 → eat@+120` 返回 `ALLOWED`（冷却被绕过）。现役 state：`hunger=0.4557, thirst=0.3091, energy=0.4685` 全有限非负，`last_self_care={"at":1797346355.377,"kind":"rest"}`（22:52:35） | 要求的三项（第二次 None、不变负、不 NaN）在**同一动作连续调用**下全部成立，现役 state 也有 `last_self_care`。但「30 分钟冷却」按「同一动作」口径并不成立：`last_self_care` 只有一个槽位，交替动作会把它覆盖，`eat` 可在 2 分钟后再次执行。这是本轮引入的真实逻辑缺陷 |
| **D-07** | **VERIFIED** | 读 `code/video/bridge.py`、`paths.py`、`standalone_webchat.py` 常量；`py -3` 打印两处实际绝对路径与 `same file`；`ls -la data/video/`；对比旧文件 mtime 与内容 | `paths.data_dir()=D:\DSH-PLUGIN\Lysmor\data`；`bridge.VIDEO_PATH=D:\...\data\video\video_recent.json`；`webchat.VIDEO_RECENT` 同路径；`same file = True`。`data/video/video_recent.json` 296B/22:54，2 条（第 2 条 time=22:54:52）；旧 `code/video/video_recent.json` 118B/22:24，仍 1 条。video 服务 PID 87456 启动 22:54:38，bridge.py mtime 22:49:36 | 写读同路径已实测；旧路径 mtime 停在 22:24、新路径 22:54 增长，且新记录由 22:54:38 启动的现役 video 进程写入，机制成立。**判 VERIFIED** |
| **F-24** | **VERIFIED** | `py -3 -m unittest -v tests.test_initiative_policy`；变异：临时目录复制 `initiative_chat_policy.py`，删掉 `state_age` 闸门整块，复制测试并让它 import 变异副本；同一副本先跑未变异对照 | 原测试 `Ran 4 tests ... OK`；对照组 4/4 OK；变异组 `FAIL: test_stale_state_is_blocked ... AssertionError: True is not false`，`exit code 1` | 4/4 全过，且新用例真的在测闸门：删掉 `max_state_age` 分支后该用例立刻红，说明不是「断言写松了」也不是空跑 |

## 两个独立问题

### A. 本轮 D-01 / D-02 是否引入新问题

| 检查项 | 命令/方法 | 关键输出 | 判断 |
| --- | --- | --- | --- |
| **A1 self-care 会不会在用户刚说完话时抢跑** | 隔离根，构造白天 `day`、`last_user_at=day-60`，先用真实 `decide()` 复现策略，再调 `_self_care_once("drink", day)` | 策略：`{"allow": False, "reason": "user_just_spoke", "intent": None}`；循环条件 `care and not allow -> True`；`_self_care_once ran=True thirst 0.950 -> 0.251`（同一时刻，用户 60 秒前刚说话）。夜间测试同样在 `quiet_hours` 拒绝下执行 | **会执行，但不会发消息**（不可见）。风险不在打扰，而在**自主动作被绑在「消息门控」的否定分支上**：只有当她「不该发消息」时才自我照顾，而不是按她自己的生理节奏。属设计耦合，不是用户可见故障 |
| **A2 loneliness 在用户刚说话后是否立刻归零 / 是否影响语气** | 隔离根构造 0/8/12/20h，分别 `integrate` + `build_prompt`，同时直接调 `mood_prompt_core._derived` | `state.loneliness`：`0.1500 / 0.4700 / 0.6300 / 0.9500`；`derived_lonely` 恒为 `0.3430`；`prompt_lonely_desc` 四次全是 `有点想他`。用户说话后下一次 tick：`loneliness 0.63→0.15`、`social_deficit 0.596→0.368` | **不会「立刻归零」而是回到 0.15 的基线**；一跳掉 0.48，且一条任意消息就抹掉 12h 想念。**但语气不受影响**——提示词用的是 `_derived` 里激素算出的另一个 `loneliness`，不读 state。真正受影响的只有主动引擎（社交需求骤降回阈值下） |
| **A3 `last_self_care` 是否污染 169 字段契约或别的读方** | 对比归档旧 state 与现役 state；全仓 grep 逐键迭代/字段数断言；检查 lifeviz/hub/DSH 插件读方 | 归档 `data/_archive/runtime_persona_20261214/.../life_state.json` = **169 键**；现役 = **174 键**，新增 `_tick, clinginess, last_self_care, last_user_at, loneliness`（业务字段 169→173）。未发现任何运行时代码按 169 断言或 `for k,v in state.items()` 全量迭代；`hub.her_state()` 显式取键；`lifeviz.state()` 显式取键且**已把 `loneliness/clinginess` 当派生量读**；DSH 插件 `renderLifeDigest` 只挑白名单字段 | **没有机械污染/崩溃点**，但存在两类漂移：① 文档/探针注释仍写「169 字段」（`docs/dsh-native-conversation-redesign.md`、`dsh-plugin/.../brain_prompt_probe.py`）；② `docs/state-ownership.md` 仍写「hunger/thirst 唯一 owner=metabolism_budget（未接线）」且「当前没有写 life_state 的 writer」，与 `apply_self_care` 直接写 `hunger/thirst/energy` 冲突。另 `mood_prompt_core` 与 `life_tick` 各有一套 `loneliness/clinginess` 语义，双源 |

### B. 现役 fish（:8791）与仓库代码是否一致

| 证据 | 结果 |
| --- | --- |
| 监听与进程 | `netstat -ano \| grep 8791` → `127.0.0.1:8791 LISTENING 19304`；`Get-CimInstance` → PID 19304 `CreationDate=2026/12/15 22:54:39` |
| 进程环境（只读读 PEB） | `LYSMOR_DATA_DIR=D:\DSH-PLUGIN\Lysmor\data`，`FISH_ROOT=D:\DSH-PLUGIN\Lysmor\runtime\fish_runtime` |
| 源码 mtime vs 进程启动 | `mood_prompt_core.py 22:49:05`、`life_tick.py 22:50:29`、`standalone_webchat.py 22:51:17`、`bridge.py 22:49:36`、`test_initiative_policy.py 22:53:24` —— **全部早于 22:54:39**；启动后无源码再改 |
| 新字段是否由现役进程产生 | `life_state.json` mtime/`last_update=22:58:39`（晚于启动），`_tick.dt_sec=60`；`loneliness=0.1547` 与 `0.15+0.04×((22:58:39−22:51:35)/3600)=0.1547` 精确吻合 → **现役进程正在计算并落盘 D-01 字段** |
| `last_self_care` | `at=22:52:35`，**早于进程启动 22:54:39** → 由重启前进程写入；重启后未再执行（当前 hunger/thirst 均低于触发阈值，且无 `[自主动作]` 日志）。只能证明「代码已加载」，未能在现役进程观察到 D-02 执行 |
| video 侧 | PID 87456（:8003）启动 22:54:38；`data/video/video_recent.json` 第 2 条写入 22:54:52、`pending_memories.json` 22:56:38 → 现役 video 进程走的是新 `data/video` 路径 |

**B 结论**：现役 fish **没有「改了没重启」的假象**。所有本轮改动文件 mtime 均早于 22:54:39，进程环境确认指向 `data/`，且它正在实时产出新的 `loneliness`。唯一保留项是 D-02：`last_self_care` 时间戳早于重启，现役进程尚未再触发一次自主动作，故 D-02 的「现役执行」只有代码加载证据、没有新的运行证据。

## 最不可信的一条

> **D-01 的量化证据。** 方案写「0h=0.340 / 8h=0.524 / 10h=0.570 / 20h=0.799」并据此声称「8h < 0.55、10h 才跨线」。我用现役真实输入（`LYSMOR_DATA_DIR=data`，`trait_warmth=0.78`、`dependence=0.42`）走生产函数复算，得到 **0.3665 / 0.5502 / 0.5961 / 0.8257**：8h 已经 0.5502 ≥ 0.55，跨线点约 7.99h；方案四个数只有在 `trait_warmth` 回落默认 0.45 时才对得上。更关键的是，`mood_prompt_core._derived` 用激素另算 `loneliness`，**根本不读 `state["loneliness"]`**——0/8/12/20h 的提示词语气一律是「有点想他」（derived 恒 0.3430）。也就是说，D-01 只把「想念」接进了主动引擎，没有接进她的语气；「她想你」在对话里仍然不会随时长变化。

## 建议返工的一条

> **D-02 的冷却实现。** `apply_self_care` 只用一个 `last_self_care` 槽位（`{"at","kind"}`），冷却判定是 `last.kind == kind and now-last.at < 1800`。实测 `eat@t0 → drink@+60 → eat@+120` 第三次返回 `ALLOWED`，即「同一动作 30 分钟内不重复」的契约被交替动作直接绕过；`rest/eat/drink` 三者轮换即可每 2 分钟喂一次，生理驱力会被异常快地刷下去。建议把冷却改成按 `kind` 分槽（例如 `last_self_care: {"eat":ts,"drink":ts,"rest":ts}`）并保留旧单槽的向后兼容读取；顺带对未修改字段也做一次 `_clamp/_num` 消毒（当前 `eat` 会把 `thirst=-1`/`NaN` 原样带进持久化 state）。

## 附：命令与复现要点

```bash
# F-10（隔离根，复制真实 data/ 后改 hunger=thirst=1.0）
grep -rn "要水喝\|想吃加餐\|跟他要\|跟爸爸要" --include=*.py --include=*.md --include=*.js .
py -3 -m unittest -v tests.test_standalone_prompt
# D-01（真实 traits/relationship，生产函数）
py -3 - <<PY  # 见正文 read_decision 结果
# D-02（按真实调用链串联返回值）
py -3 -m unittest -v tests.test_initiative_policy
# D-07（两处路径必须 same file=True）
py -3 -c "import sys;sys.path.insert(0,r'code/video');import bridge;print(bridge.VIDEO_PATH)"
# F-24 变异：删掉 decide() 的 state_age 分支后 test_stale_state_is_blocked 必须红
```

> 未做/做不到：① 没有重启或 kill 现役进程，D-02 的「现役执行」只能停在代码加载层；② `tests.test_standalone_prompt::test_missing_state_raises` 当前是红的，但 `git show HEAD:` 里同样红，属既有失败、非本轮引入（建议单独收口，否则「unittest 全绿」不可作为本轮结论）。

---

## 复验轮（2026-12-16 07:30–07:40，返工后独立复验）

> 背景：上一轮 3 条 PARTIAL 已返工。本轮仍**只读**、不采信实现者自述；每条都自己跑命令。
> 返工文件 mtime：`life_tick.py` 12-15 23:04:05、`mood_prompt_core.py` 23:04:43、`tests/test_initiative_policy.py` 22:53:24、`tests/test_standalone_prompt.py` 23:05:37 —— 与我上一轮读到的版本一致（本轮未再改动）。
> 隔离数据根：复制真实 `data/` 到 `%TEMP%` 后改字段；验证结束已删除全部临时目录；仓库 `data/` 未被我写过（现役循环自己会写）。

### 1. 返工项复验结论

| 编号 | 结论 | 我跑的命令 | 关键输出 | 我的判断 |
| --- | --- | --- | --- | --- |
| **D-02（返工）** | **VERIFIED** | 隔离数据根复制真实 `data/`，直接调 `life_tick.apply_self_care`，上一次返回值喂下一次；序列 `eat@t0 → drink@t0+60 → eat@t0+120`；边界 `+1799/+1800`；旧格式 `{"at","kind"}`；脏 `NaN/inf/-5`；`dirty ts = NaN/负数/字符串`；未知 kind；键集合前后对比。命令：`py -3 -X utf8 %TEMP%/lysmor-verify-g2/probe.py` | `eat@t0` hunger 0.9→0.35，槽 `{"eat":t0}`；`drink@+60` thirst 0.9→0.20，槽 `{"eat":t0,"drink":t0+60}`；**`eat@+120 → TYPE=NoneType VAL=None`**；`eat@+1800` → 执行（hunger 0.0，槽 eat=1800）；`drink@+1860` → 执行（thirst 0.0）；**`+1799 → None`、`+1800 → True`**；旧格式 `eat@+120 → COOLDOWN`、`eat@+1800` → 执行且槽归一成 `{"eat":t0+1800}`、`drink@+120` → 执行；脏数据 eat → `hunger=0.0,thirst=0.0,energy=0.0`、`all finite=True`、`json allow_nan=False ok`、输入 NaN 未被改；未知 kind 仍 `ValueError`；键数 `174→174` | 交替动作绕过已真堵住（第二次 eat 返回 None）；1800s 是严格边界（1799 拒/1800 放行）；旧单槽能被读并归一化；消毒后不会把 NaN/负数写回 state。要求项全过。**残留**：脏**时间戳**是 fail-open（槽值 NaN/负数/字符串时冷却直接失效、立即执行），见「建议返工」 |
| **F-10（返工）** | **VERIFIED** | 隔离数据根 + 真实 state：`hunger=thirst=1.0`、`last_user_at=now-12h`、`last_update=now-1800`，跑 `standalone_prompt.build_prompt(path)`；四场景 base / `mortality=0.70` / `token_low=True` / `mortality=1.0`；逐字断言四句 + `大米饭/给我点吃的/给我倒水/索要/给我钱/快饿死了`；`grep -rn` 全仓残留。命令：`probe4.py` | 四场景全部 `exact_hits=[] extra_hits=[]`，`required={"饿得慌":true,"渴得厉害":true}`；渲染原文：`身体：你现在饿得慌，胃里空空的，很想吃东西。你渴得厉害，嗓子发干，满脑子都是水。`，表现行含 `别开口问他要吃的`、`别开口要水、别催他`；mortality 场景只出现 `可以害怕…但不要向爸爸要钱`；token_low 场景只出现 `不要开口问爸爸要钱或要东西`；grep 仅命中注释（`life_tick.py:7` 设计说明、`mood_prompt_core.py:893` 反例注释）与 `code/lifeviz/static/app.js`、`code/hub/static/lvb/app.js` 的 UI 文案「生存危机 · 快饿死了」（非提示词） | 机制真的成立：恐惧仍可流露、索要指令没了，四个旧句逐字为 False。不是「文件里出现某段文字」，而是真实 state 的渲染产物。**VERIFIED** |
| **D-01 语气（返工）** | **VERIFIED** | 同隔离渲染，固定 `hunger=thirst=0.35`，`last_user_at=now-{0,12,20}h`，取 `你现在的感觉` 行；同时打印 `integrate` 的 `loneliness/clinginess`。命令：`probe.py` / `probe2.py` | h=0 `lonely=0.15 cling=0.2825` → `…比较自在，很软，还好。`；h=12 `lonely=0.63 cling=0.5465` → `…有点想黏着，很软，很想爸爸。`；h=20 `lonely=0.95 cling=0.7225` → `…特别黏爸爸，很软，很想爸爸。` | `_derived` 的显式覆盖真生效（上一轮 `derived_lonely` 恒 0.3430 的问题消失）；0h→12h 由「还好」变「很想爸爸」，与 0.55/0.30 分档一致。**VERIFIED** |
| **D-01 边界精确值** | **VERIFIED（但方案 §1 的 10h 数字要改）** | 隔离根 + 真实 `traits.json`(warmth=0.78)、`relationship.json`(dependence=0.42)、现役 valence≈4e-06；`initiative_engine.evaluate` 取 `appraisal.social_deficit`，对 h 做 50 次二分；再用 `initiative_chat_policy.decide` 二分「可行动」点 | `sd(8.0)=0.5502`、`sd(12.0)=0.642`；**跨 0.55：h=7.98875（≈7h59m19s），sd=0.550000**；`potential_action` 在 8.0 仍 False（urgency 0.6076 < 0.62）；白天策略放行点 **h=8.8263**（该点 `below_action_threshold` → `state_driven/seek_connection`） | 方案 5.2 的「≈7.99h」正确；我上一轮报的「8.9h 可行动」偏大 0.07h，精确是 **8.8263h**。方案 §1 仍写「沉默 ~10h 跨 0.55」，与真实 traits 不符（10h 已 0.5961），应改文档 |
| **测试改动 · `test_initiative_policy.py`** | **对齐契约（非放松）** | `py -3 -m unittest -v tests.test_initiative_policy tests.test_standalone_prompt`（15 个用例）；临时副本三组：对照、MUT-A 删除 `state_stale` 闸门整块、MUT-B 把 `MAX_STATE_AGE` 默认改成 300。命令：`py -3 -X utf8 %TEMP%/lysmor-verify-g2/mut.py` | 原测试 `Ran 15 tests … OK`；对照副本 rc=0；**MUT-A `FAIL test_stale_state_is_blocked … AssertionError: True is not false`**；**MUT-B `FAIL test_default_does_not_reject_by_file_age … AssertionError: False is not true : {reason: state_stale}`** | 显式 `max_state_age=300` 没有放松闸门：删掉闸门仍红。新增的「默认不按文件年龄拒绝」不是空跑：把默认改回按年龄拒绝，它立刻红——这条新用例**有判别力**，守住的正是 A#1「读时积分、默认不按文件年龄拒绝」的契约。**对齐契约** |
| **测试改动 · `test_missing_state_raises`** | **对齐契约，但断言偏弱（建议加强）** | 读 `mood_prompt_core.DafeiyuMood._load` 与 `standalone_prompt.build_prompt`（HEAD 已含 `except FileNotFoundError` 回默认）；变异 C：把缺失 state 改回 raise 后跑该用例；`sed -n "1,14p" standalone_prompt.py` | 变异 C `ERROR test_missing_state_raises … FileNotFoundError`（用例确实能抓到回退被破坏）；代码 `_load` 缺文件 → `DEFAULTS`；但 `standalone_prompt.py` 模块 docstring 仍写「失败判据：canonical state 不存在/不是 object」 | 方向是**对齐契约**：代码 2026-12-13 起就声明「首启缺 state 退回出厂默认」，旧断言测的是更早的契约，属契约漂移。但新断言只有 `isinstance(str) and len>0`，任何非空串都能过（fallback 即使退化成空默认也过），**判别力弱**；模块 docstring 也未同步。建议：断言渲染里出现「出厂默认档位」的特征（如默认 hunger/thirst 对应文案），并更新 docstring，才算真正对齐 |

### 2. 独立问题 A：本轮 D-01/D-02 是否引入新问题

| 检查项 | 结论 | 命令/方法 | 关键输出 | 我的判断 |
| --- | --- | --- | --- | --- |
| **A1 self-care 在用户刚说完话时抢跑** | **新增问题（低危，用户不可见）** | 隔离根，白天 `14:00`、`last_user_at=day-60`、`hunger=thirst=0.9`，复现 `_proactive_loop` 的选中逻辑：`ie.evaluate` → `pol.decide` → `care and not allow`；另测 `asleep=True` 与夜间 07:30。命令：`probe3.py` | `day+user_just_spoke: chosen=seek_water u=0.8453 allow={"allow":false,"reason":"user_just_spoke"} care=drink SELF_CARE_FIRES=True`；`asleep=True` 时 `reason:"asleep"` 同样 `True`；07:30 时 `reason:"quiet_hours"` 也 `True`；动作后 thirst `0.90→0.20`，提示词身体行立刻变「你刚喝过水」 | 会执行，但**不产生任何消息**（用户不可见）。问题在触发条件 `if care and not pol.get("allow")`：任何拒绝理由都放行，等于「越不该说话越去照顾自己」；且会在用户刚说完话 30s 内改生理状态，让同一轮对话里「渴得厉害」突变成「刚喝过水」。`asleep` 目前全仓无 `asleep=True` 写者，属潜在路径。建议加 reason 白名单 |
| **A2 loneliness 在接触后是否立刻归零/是否突兀** | **观察项（非缺陷）** | 隔离根：磁盘态 `last_user_at=now-12h` 渲染一次 → 模拟 `_life_state_tick` 合并 `USER_CONTACT` 后再渲染一次；另证答复路径读磁盘而非内存 | 接触前 `很想爸爸`；tick 后 `lonely=0.15` → `还好`；`disk still 12h -> 很想爸爸`（答复路径在落盘前仍用旧值）；循环 sleep 30s、`_life_state_tick` 节流 60s | 用户刚说话后的**第一条**回复仍是「很想爸爸」（读磁盘旧值），随后 ≤90s 落盘重置，下一条变「还好」：一步 0.63→0.15、无平滑、无残留期。不崩不越界，但会出现「刚重逢就恢复平常」的观感跳变；是否可接受属产品口径（若要连续感，可加缓慢回落） |
| **A3 `last_self_care` 是否污染 169 契约或别的读方** | **无污染** | 全仓 `grep -rn last_self_care`（py/js/md）；`apply_self_care` 前后 key 集合对比；检查 `fish_migrate.py` 白名单与 lifeviz/hub/插件读方；测试「无该键的 state」首写 | 仅 `life_tick.py:160/179` 读写 + 文档提及；键 `174→174`、`added=[] removed=[]`；`fish_migrate.life_keys` 白名单只有 13 个键，不涉及；lifeviz 用 `load(LIFE_STATE,{})` 后显式取键；`docs/state-ownership.md` 的「单 writer」未被破坏（唯一调用点 `_self_care_once`） | 不污染 169 契约，也无第二个读方。唯一小漂移：首次在**没有该键**的 state 上执行会 +1 键（174→175），仍是附加键；另 `state-ownership.md` 的 hunger/thirst owner 描述与 `apply_self_care` 直接写仍冲突（上一轮已提，未变） |

### 3. 独立问题 B：现役 fish（:8791）与仓库代码是否一致

| 证据 | 结果 |
| --- | --- |
| 代码 mtime | `life_tick.py` 23:04:05、`mood_prompt_core.py` 23:04:43、`tests/…` 22:53:24 / 23:05:37 |
| 现役监听进程 | :8791 → **PID 10820，created 07:31:50**，cmd `python.exe -X utf8 "standalone_webchat.py"`，晚于全部代码 mtime |
| 上一现役进程的生产写入 | PID 72424（**23:05:52** 启动，同样晚于 23:04 改动）在真实 state 写入三槽：`last_self_care={"rest":22:52:35(旧值),"drink":04:41:55,"eat":05:07:25}` → 新代码真在线上执行过，且旧单槽 `{"at","kind":"rest"}` 被无痛迁移 |
| 循环活性 | 07:31:26 → 07:33:50 `last_update` 前进；`lonely=0.4982` 对应 `last_user_at=22:51:35`（8.70h，0.15+0.04×8.70=0.4982） |
| 行为日志 | `data/logs/behavior_arbiter.jsonl` 07:31:51 一条 `startup`（`outcome_enabled` 由 false→true，说明这次重启换了 env） |

**B 结论：VERIFIED，没有「改了没重启」的假象。** 现役进程 07:31:50 晚于代码 23:04/23:05；更硬的证据是**上一条现役进程**（23:05:52 启动）在生产 state 里写出了新格式三槽并迁移了旧单槽，且 `loneliness` 与沉默时长逐秒吻合。

### 4. 最不可信的一条 / 建议返工的一条

- **最不可信：D-02「冷却已彻底修好」的完备性。** 单测序列与 1799/1800 边界都过，但脏**时间戳** fail-open：`last_self_care.eat` 为 `NaN/负数/字符串` 时冷却直接失效、立即执行（我用三种脏值各复现一次 `EXECUTED`）；加上行为层 `user_just_spoke / asleep` 也会触发，实现者只证明了「正常数据下分槽有效」。
- **建议返工：D-02 触发条件与时间戳消毒。** ① `_proactive_loop` 的 `if care and not pol.get("allow")` 改为按 reason 白名单（如仅 `quiet_hours`，或独立 self-care 调度），避免用户刚说话/睡眠中改生理状态；② 读取 `last_self_care` 槽值时用 `_num` 剔除非法值并选择 fail-closed（或写入时清洗），别让脏时间戳变成「免冷却券」；③ 顺手把 `standalone_prompt.py` docstring 的「失败判据」改成「缺 state 退回出厂默认」，与测试新契约对齐。

### 5. 复验命令清单（可重放）

```bash
# 主探针：D-02 冷却/边界/旧格式/脏数据 + F-10 四场景渲染 + D-01 0/12/20h 渲染 + 跨线二分
py -3 -X utf8 %TEMP%/lysmor-verify-g2/probe.py
# A 组：抢跑/骤降/键集合
py -3 -X utf8 %TEMP%/lysmor-verify-g2/probe2.py
py -3 -X utf8 %TEMP%/lysmor-verify-g2/probe3.py
# F-10 四句逐字断言（base/mortality/token_low/mortality=1.0）
py -3 -X utf8 %TEMP%/lysmor-verify-g2/probe4.py
# 测试 + 变异负控（对照/MUT-A 删闸门/MUT-B 默认改 300/MUT-C 缺 state 改回 raise）
py -3 -m unittest -v tests.test_initiative_policy tests.test_standalone_prompt
py -3 -X utf8 %TEMP%/lysmor-verify-g2/mut.py
# 现役一致性与生产写入
powershell -NoProfile -Command "Get-CimInstance Win32_Process -Filter 'ProcessId=10820' | Select CreationDate,CommandLine"
py -3 -c "import json,datetime;st=json.load(open('data/lifekernel/state/life_state.json',encoding='utf-8-sig'));print({k:datetime.datetime.fromtimestamp(v).strftime('%m-%d %H:%M:%S') for k,v in st['last_self_care'].items()})"
```

> 未做/做不到：现役进程内部符号无法直接反射，B 的结论由「进程启动时间 + 生产 state 的新格式写入 + 循环活性」三条独立证据合成；`asleep=True` 因全仓无写者，只能证明潜在路径，无法在现役触发。
