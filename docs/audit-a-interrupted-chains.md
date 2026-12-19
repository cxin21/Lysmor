# Lysmor 中断链路与未接线实现审计（A 组）
> **文档状态：historical（历史证据，非当前规范）** · 当前有效设计见 [DESIGN-INDEX.md](DESIGN-INDEX.md)

> 一句话总览：全仓 23 条链路存在「定义无调用 / 只写不读 / 只读不写 / 路径传错 / 迁移丢依赖 / 静默异常」，其中 9 条构成一条完整因果链——`life_state` 无运行期写手 → 状态冻结 28.2 小时 → 主动性策略判 `state_stale` 直接拒绝 → push 队列永不生成 → 插件通知面恒空，她因此**从 2026-12-14 16:29 起再未主动说过一句话**。

审计时刻：2026-12-15 20:40~21:00（Asia/Shanghai）。仓库根：`D:\DSH-PLUGIN\Lysmor`。九服务均在监听：8002/8003/8005/8006/8007/8009/8010/9455/8791。

## 断点清单（按影响从大到小）

| # | 链路 | 断点位置(file:line) | 证据（命令 + 关键输出） | 影响（谁受影响、多久） | 修复代价 | 是否需产品口径 |
|---|---|---|---|---|---|---|
| 1 | **生命状态 → 主动性策略**：`life_state.last_update` 无运行期写手，策略按 300 秒判过期后永久拒绝主动行为 | `runtime/fish_runtime/lifekernel/initiative_chat_policy.py:16`（MAX_STATE_AGE=300）、`:40-41`（state_stale）；`docs/state-ownership.md:39-40` 自认「当前开源 runtime 没有正式写 life_state 的 writer」 | `grep -rn "last_update" --include=*.py .` → 唯一写手 `runtime/fish_seed.py:182`（种子）；`data/lifekernel/state/life_state.json` 的 last_update=1797236958 = **2026-12-14 16:29**，距审计 28.2h；只读复算 `decide()` 输出 `{"allow": false, "reason": "state_stale"}`；被删的旧写手见 `git show 6a5be25^:code/plugins/astrbot_plugin_companion_mood/main.py` 第 1162、4692 行 `state["last_update"] = now` | 她永不主动说话；push 队列空；插件「主动消息」面永远空白；持续 ≥28 小时（自 12-14 16:29） | 中（需且仅需接一个合法 writer） | 是 |
| 2 | **鱼脑自启/重启路径不注入数据根**：`DATA_ROOT` 回落到代码目录，读空状态 | `重启并验证.cmd:15`（无 env）；计划任务 `\LysmorFishBrain`；对照 `dsh-plugin/lysmor-companion/scripts/services.ps1:103`（唯一正确注入点） | `schtasks /query /tn LysmorFishBrain /v /fo LIST` → `Task To Run: pythonw.exe -X utf8 ...\_schtasks_boot.py`、`Start In: N/A`、`Last Run: 2026/12/14 23:59:00`；`runtime/fish_runtime/lifekernel/_schtasks_run.log` boot `2026-12-14 09:39:46` 抛 `FileNotFoundError: ...runtime\fish_runtime\lifekernel\state\life_state.json`；`.logs/fish.log` 6 次「状态文件不存在：...runtime\fish_runtime\lifekernel\state\life_state.json」 | 开机自启或点「重启并验证」时鱼脑盲跑：人格/关系/生命全读不到，记忆召回恒 0，主动性判 asleep；仅靠手工跑 services.ps1 时才正常 | 低 | 否 |
| 3 | **视频服务读不到自己的配置 → 所有 LLM 调用 KeyError** | `code/video/server.py:103`（CONFIG_PATH=`code/video/config.json`）、`:1889`、`:2054`（裸取 `CFG["api_key"]`）；写侧在 `configure.py:210-211`（`data_dir/video/config.json`） | `ls code/video/config.json` → No such file；`ls data/video` → 不存在；`grep -c "日记] loop 异常" .logs/video.log` → **86**，同文件 `grep -c api_key` → **86** | 8003 的视频通话回复、每 20 分钟的「她自己写日记」、陪玩点评、笔记落盘全部在 LLM 调用前炸掉；她「写日记」从未成功过一次（86 次循环异常） | 低-中 | 否 |
| 4 | **长期记忆只读不写**：记忆库全程 `mode=ro`，待写入队列无消费者 | `code/video/server.py:1259`、`:1287`、`:1395`（`file:...?mode=ro`）；`code/video/bridge.py:57-75` + `code/video/pending_store.py` docstring（消费者=「独立聊天服务」，已随 A6 退役） | `grep -rn "INSERT INTO livingmemory" --include=*.py .` → **0 命中**；`data/livingmemory/livingmemory.db` 94208B、mtime **2026-12-14 15:49** 不再变化；唯一相关文件是 `code/video/pending_memories.json.lock`，`find . -name pending_memories.json` → 无 | 新对话/事件永不入库，记忆星图与召回只能用 12-14 之前的种子记忆；记忆冻结 ≥28h 且不可逆累积 | 中 | 是（谁写长期记忆） |
| 5 | **提醒功能与回复清洗依赖已缺失的 vendor 模块** | `runtime/fish_runtime/lifekernel/standalone_webchat.py:83-102`（`lifekernel/vendor/fish_clean.py`）、`:104-112`（`vendor/fish_remind_core.py`）；`:880-886` 解析器为 None 时直接 return | `ls runtime/fish_runtime/lifekernel/vendor/` → **No such file or directory**；`.logs/fish.log`：`fish_clean 缺失`×**15**、`提醒解析模块缺失，跳过提醒登记`×**12**；`data/lifekernel/state/standalone_reminders.json` 不存在（全仓仅 `undefined/` 下有一份测试夹具） | 「提醒你…」能力 100% 失效：用户说「提醒我」不会登记、不会触发、不会提醒；回复清洗降级为去零宽字符 | 低 | 是（vendor 参考实现是否随包分发） |
| 6 | **主动消息推送队列永不生成，且插件端无投递代码** | 生产 `standalone_webchat.py:859-877`；消费 `:1215`（/api/push）；插件 `dsh-plugin/lysmor-companion/src/index.js:1717-1718`、`:662`、`:913`（只进面板缓存） | `find . -name push_queue.jsonl` → **无结果**；`ls data/webchat/` → 不存在；三个 `_push_append` 触发点全部上游断：`:566` 需 `data/token_status.json`（不存在）、`:752` 需主动性放行（被 #1 挡死）、`:921` 需提醒解析（被 #5 挡死）；`data/logs/chat_proactive.jsonl` 不存在 | 主动消息、余额提醒、提醒到点三条推送全部为 0；`lysmor_push` 工具恒返回「(无新推送)」；即使有数据，插件也只渲染面板，不会投递进任何 DSH 会话 | 中 | 是（主动消息是否要进会话） |
| 7 | **视频 ↔ 大平层的情绪事件反向通道路径不一致且无消费者** | 写侧 `code/houseviz/server.py:40`（`data/state/mood_events.jsonl`）；读侧 `code/video/server.py:804`（`code/houseviz/mood_events.jsonl`，由 CONFIG_PATH 反推）、`:3313`、`:3466` | `find . -name mood_events.jsonl` → **无结果**（两边都没生成）；`grep -rn mood_events` 在 `dsh-plugin/*/src`、`code/hub`、`code/lifeviz` → **0 命中** | 她在阳台散心、开冰箱、喝水的正向反馈永远回不到视频侧；反向通道「路径错 + 无人读」双缺，行为闭环断裂 | 低 | 否 |
| 8 | **内核健康文件有读无写，告警永远一切正常** | 定义 `standalone_webchat.py:63`；唯一读取 `:1198-1215`（`/api/system-alert`），异常被 `LOG.debug` 吞 | `find . -name life_health.json` → 不存在；`grep -rn life_health` → 仅读取方 2 处，无写方 | `/api/system-alert` 恒返回 `{"active": false, "status": "ok"}`：内核挂死、代谢异常、记忆写失败都不会浮到插件三态灯与「生命健康」提示 | 低 | 否 |
| 9 | **周期性维护全部只有 CLI、没有调度器** | `code/tools/nightly_brain.py:21-22`、`code/tools/persona_daily.py`、`code/memoryrhythm/rhythm.py`、`code/tools/make_backup.py` | `schtasks /query /fo LIST` 中与业务相关的只有 `\LysmorFishBrain`，无记忆/人格/备份任务；`grep -rn "nightly_brain\|persona_daily" --include=*.ps1 --include=*.cmd --include=*.py` → 仅 docs 与文件自身（0 调用方）；`rhythm.py:29-31` 仅为 `--apply` 手工 CLI | 记忆衰减、场景卡刷新、人格巩固/护栏、备份与账本核对**从不运行**；记忆库既不入新也不衰减，长期看是死库 | 中 | 是（哪些必须自动化） |
| 10 | **「她的手」存在两套实现，启动脚本指向 501 占位版** | `open_entry.py:34`（`../services/hands/server.py`）vs `dsh-plugin/lysmor-companion/scripts/services.ps1:31`（`code\lab\hands\hands_server.py`）；`code/hub/server.py:420` 硬编码 `hands_write_open = False` | 占位版自述 `services/hands/server.py:5,11`「不注入键鼠」「POST /do → 501」，实测 `:80-88` 返回 501；真实版 `code/lab/hands/hands_server.py:1210`（PHYS_ACTIONS）、`:1304`、`:1328`（/do 真执行）；两处启动脚本各指一套 | 用「打开入口」拉起服务时，8003 的 `_hands_do`（`code/video/server.py:2357-2361`）打到 501 静默失效；同时 Hub 权限面板对真实能力表述错误（把真版说成 501） | 低 | 否（建议统一为一份） |
| 11 | **「她的笔记」写入路径指向不存在的代码目录** | `code/video/server.py:395-396`（`HER_NOTES = <code>/state/her_notes.jsonl`）、写入 `:399-411`、读取 `:3541`；插件读 `src/index.js:1012-1013` | `ls code/state` → No such file or directory；`find . -name her_notes.jsonl` → 无结果；`.logs/video.log` 中「写入失败」**0 次**（说明当前因 #3 根本走不到写入） | 笔记/日记页面永远为空；一旦 #3 修好，写入会立刻因目录不存在而转到「写入失败」分支，形成第二个静默点 | 低 | 否 |
| 12 | **统一对话口径模块静默失效（import 路径指到数据根）** | `code/video/server.py:54-58`（`sys.path.insert(0, os.path.join(_DATA_DIR, "dialogue"))` → `data/dialogue`）；真实模块在 `code/dialogue/channel_spec.py` | `ls data/dialogue` → 不存在；`except Exception: chspec = None` 吞掉 ImportError；`:1144-1164` 全部 `if chspec is not None` 静默回退硬编码 | 网页/视频/眼镜/陪玩/主动消息的 max_tokens、max_chars、overlay 口径实际各自硬编码；「一个来源」的设计目标未生效 | 低 | 否 |
| 13 | **主动性决策日志与引擎 CLI 无任何调用方** | `runtime/fish_runtime/lifekernel/initiative_engine.py:365`（append_decision）、`:402`（仅 `__main__` 内调用） | `grep -rn "append_decision" --include=*.py .` → 仅同文件 2 处；`data/logs/initiative_decisions.jsonl` 不存在；`grep -rn initiative_engine.py` 在 ps1/cmd/plugin 中 → 0 | 主动性「影子记录」通道空转：没有任何决策轨迹可审计，排障只能现场复算（本次审计即如此） | 低 | 否 |
| 14 | **代谢预算模块零引用（开源参考层未接线）** | `runtime/fish_runtime/lifekernel/metabolism_budget.py` 全文；`docs/state-ownership.md:11`「metabolism_budget.step()（参考模型，当前未接线）」 | `grep -rn "metabolism_budget\|MetabolismBudget" --include=*.py --include=*.js .` → **0 命中**（除文件自身 docstring） | 能量/水/血糖库存不演化，饥饿与口渴不随时间推进；与 #1 互为因果（它被指定为唯一合法 writer，但从未接入） | 中 | 是 |
| 15 | **`MEMFIX_TOOL` 死常量，目标文件已随迁移删除** | `standalone_webchat.py:66`（`MEMFIX_TOOL = ROOT/tools/memory_correct.py`） | `grep -n MEMFIX_TOOL standalone_webchat.py` → **仅 1 行（定义处）**；`ls runtime/fish_runtime/tools/` → 只有 `vision_gateway.py`；`git show --name-status 6a5be25` 的删除清单含 `code/tools/memory_correct.py` | 记忆纠错（memfix）入口不可达：配置里指向的工具不存在，且代码也没有调用点 | 中 | 是（是否需要纠错能力） |
| 16 | **内核事件队列只写不读** | 生产 `runtime/fish_runtime/lifekernel/chat_context.py:8`（append_event）+ `standalone_webchat.py:58,174` | `data/lifekernel/out/mood_event_queue.jsonl` 4449B、mtime **20:33** 持续增长；`grep -rn "mood_event_queue\|KERNEL_QUEUE"` → 只有定义与写入，**无读取方** | 内核事件无界堆积（无 TTL、无清理、无消费者），「事件→行为」设计只完成了生产端 | 中 | 是 |
| 17 | **DSH 会话镜像日志只写不读** | `standalone_webchat.py:71`（DSH_TURNS）、`:424-427`（append） | `grep -rn "dsh_turns" --include=*.py --include=*.js .` → 仅该文件；`/api/today-summary` 实际读 `standalone_chat.db`（`bridge_api.py:142`）；文件 838B、mtime 19:45 停更 | DSH 侧对话镜像无人消费；「今日摘要」统计的是网页聊天库，DSH 会话不计入 | 低 | 是（统计口径） |
| 18 | **行为仲裁日志只写不读** | `standalone_webchat.py:596`（BEHAVIOR_LOG）、`:603`（_plog） | `data/logs/behavior_arbiter.jsonl` 1300B、mtime 18:49；`grep -n "open(\|json.load" runtime/fish_runtime/lifekernel/behavior_arbiter.py` → 0 命中（模块纯计算，不读日志） | 仲裁选择（stay_silent / continue_topic）不可回溯，静默拒绝无法定位 | 低 | 否 |
| 19 | **`services/console` 从未被启动且默认端口与 hands 冲突** | `services/console/server.py:30`（`CONFIG = {... port: 8010}`）、`:177` | `grep -rn "services/console" --include=*.py --include=*.ps1 --include=*.cmd .` → **0 命中**；`services/console/server.py:12` 自述「独立于正式栈」；`services.ps1:31` hands 同样占 8010 | 死代码 + 端口地雷：谁先起谁占 8010，后起者静默失败；且无人引用故永远不被发现 | 低 | 否 |
| 20 | **旧网页聊天桩仍可启动但已退役，文档还指它存运行数据** | `code/webchat/server.py:3`（shim → standalone_server）、`code/webchat/standalone_server.py:190-195`（/api/push 恒空、/api/doodles 恒 []） | `open_entry.py:26` 注释「原 code/webchat/server.py 桩栈退役」；`grep -rn "code/webchat"` → 仅 docs 与 `tests/test_security_paths.py:20`，无启动方；`docs/state-ownership.md:17` 仍写 `code/webchat/data/chat.db`，实际 `code/webchat/` 下无 `data/` | 死代码可被误启动成第二个聊天口（8001），与 8791 双脑；文档把不存在的数据路径当事实 | 低 | 否 |
| 21 | **仓库根出现 `undefined/` 裸目录（路径拼接未定义变量的残留）** | 仓库根 `undefined/`、`undefinedtemplysmor_r9_root/` | `find undefined undefinedtemplysmor_r9_root` → `undefined/temp/lysmor_r9_root/lifekernel/state/standalone_reminders.json`（测试夹具）、`undefinedtemplysmor_r9_root/lifekernel/state/standalone_chat.db`；`grep -rn lysmor_r9_root` 全仓 → **0 命中**，无法定位生成脚本 | 未知来源的路径注入残留会污染仓库、备份与打包；提示存在把未定义变量直接拼进路径的代码 | 低 | 否 |
| 22 | **鱼脑 LLM 单点依赖 DSH 宿主代理** | `runtime/fish_runtime/llm_config.json`（`api_base: http://127.0.0.1:51049/__lysmor-companion/llm/v1`，`_lysmor_managed`）；写入 `src/config.js:151-178`，自愈 `:187-202` | `cat runtime/fish_runtime/llm_config.json` 见上；`.logs/fish.log`「模型返回空内容，本轮不落库」×**2** + 「回复没有实际文字」×2 | DSH 未开或端口漂移时，鱼脑回复为空且**不落历史**（静默），用户侧只表现为「她不回话」；自愈仅在插件加载且端口变化时触发 | 中 | 是（是否允许独立后端） |
| 23 | **houseviz 967 次 `tick failed: 'dining'`（已修复，但日志无时标无告警）** | 历史日志 `.logs/houseviz.log:2` 起；修复已落在 `code/houseviz/server.py:199-223`（`_derive_room_nodes` 从 plan.spots 反推房间节点） | `grep -c "tick failed" .logs/houseviz.log` → **967**；`grep -c "大平层服务"` → 11（11 次启动）；现役 `data/state/house-state.json` mtime **20:44** 且 `/api/house` 返回 pos 变化 → tick 已正常 | 房间模拟、走动、状态落盘曾全停（期间无法估长：日志无时间戳）；现状已恢复，但同类后台异常仍只 `print` 一行、无告警、日志不轮转 | 低 | 否 |

## 跨条目的共性规律

1. **断点几乎全部落在「代码根 / 数据根」这条边界上。** 23 条里有 7 条（#2、#3、#7、#11、#12、#15、#20）是同一根因的不同表现：`LYSMOR_DATA_DIR` 只在 `services.ps1:103` 注入，其它入口（`重启并验证.cmd`、`\LysmorFishBrain` 计划任务、各模块自己 `sys.path` / `CONFIG_PATH` 反推）要么不注入、要么用代码目录反推数据目录。`docs/state-ownership.md:39` 也承认「没有正式 writer」，说明数据根契约从未真正收口。
2. **v0.6.0 standalone 迁移是一次「只删写手、保留读方」的单向手术。** `6a5be25` 删掉了 4814 行的 astrbot mood 插件（原 `last_update` 写手）、`code/tools/memory_correct.py`、`she_state.py`、`feed_her.py` 等一整层写手/维护脚本，但没有等价替代。于是所有读方都还在、写入端全空，形成系统性「数据冻结」而不是零散 bug（#1、#4、#9、#14、#15、#21 同源）。
3. **降级契约把断裂变成了静音。** `try/except + LOG.debug + 按 asleep/空处理/降级清洗` 的写法出现至少 9 次（#5、#8、#11、#12、#13、#17、#18、#22、#23）。好处是不崩，代价是断裂只能靠人工数日志条数发现：本次 967 条 tick 失败、86 次 api_key KeyError、15 次 vendor 缺失全部藏在 `.logs/*.log` 里，没有任何一条进告警面（因为 #8 的告警文件本身无写方）。
4. **凡是「队列/日志」型资产，普遍只有生产端。** push_queue、mood_event_queue、dsh_turns、behavior_arbiter.jsonl、her_notes 都是「写入有代码、读取无代码」，且都没有 TTL 或清理策略（#6、#11、#16、#17、#18）。这类资产不立刻报错，只会静默增长或静默空白。
5. **同一能力存在两套实现，静态阅读会得出相反结论。** hands（501 占位版 vs 真执行版，见 #10）、webchat（退役桩 vs fish 脑，见 #20）、services/* 通用骨架 vs code/* 正式栈（`services/console` 甚至与 hands 撞 8010，见 #19）。启动脚本各指一套，谁先监听谁生效，导致「代码上写着支持」与「运行时实际能力」长期不一致。
6. **编排层整体缺失。** 除鱼脑自启（且该自启本身 #2 是坏的）外，记忆衰减、场景卡刷新、人格巩固、备份、决策日志这些周期任务都只有 CLI 入口、没有调度器（#9、#13）。「每天 04:00」「夜间」只存在于文档与 docstring 里。

## 已核对但不成立的说法（避免误伤）

- **「`standalone_webchat.py` 的 `_crisis_note` 定义后从未被调用」——不成立。** 该文件里的函数名是 `_crisis_note_for`（`:385`），它在 `:388` 调用 `mood_prompt_core.py:1250` 的 `_crisis_note`，结果写入 `:1264` 的 `crisis` 字段，调用链完整。
- **「`life_state` 的 trait_* 与 `traits.json` 未同步，性格句恒走中性档」——不成立（当前数据）。** `data/state/persona/traits.json` 为 0.78 / 0.86 / 0.58，`data/lifekernel/state/life_state.json` 的 `trait_warmth` / `trait_sensitivity` / `trait_resilience` 同为 0.78 / 0.86 / 0.58；`mood_prompt_core.py:1023-1025` 读的是同一份值。
- **「houseviz 的 967 次 tick failed 仍在发生」——不成立（现状）。** 修复已在 `code/houseviz/server.py:199-223`，现役进程 18:28 启动（晚于 09:06 的修复提交），`data/state/house-state.json` 20:44 仍在更新。该条按「历史事故 + 无告警」计入 #23。

## 方法与覆盖范围（可复现）

```text
入口清点：open_entry.py:27-35 / scripts/start-all.ps1 / dsh-plugin/.../scripts/services.ps1:25-39 / 重启并验证.cmd
状态文件矩阵：grep -rn "life_state|push_queue|mood_event_queue|dsh_turns|her_notes|pending_memories" --include=*.py --include=*.js
写入方判定：逐个 grep json.dump / open(...,w) / INSERT INTO / mode=ro，配合 mtime 与体积对比
日志签名：grep -cF 关键串（967 / 2263 / 86 / 15 / 12 / 6 / 2），并核对进程启动时间与修复提交时间
迁移考古：git show --name-status 6a5be25；git show 6a5be25^:<被删文件> 定位原写手
运行时只读复核：schtasks /query /tn LysmorFishBrain /v；curl 127.0.0.1:{8005,8007,8791}/api/*；Get-CimInstance 取 pid 命令行
```

## 未验证项（不当作结论）

- 现役 fish 进程（pid 79444）的**环境变量未直接读取**。判断它当前数据根为 `data/` 的依据是两条独立旁证：`/api/proactive-status` 的 `last_tick_at` 与 `data/lifekernel/state/standalone_proactive.json` 内的 `last_tick_at` 一致（1797338496 ≈ 1797338526），而 `runtime/fish_runtime/lifekernel/state/` 下的同名文件停留在 12-14。属强旁证，非 env 直读。
- `undefined/` 与 `undefinedtemplysmor_r9_root/` 的**生成脚本未定位**（全仓无 `lysmor_r9_root` 字符串命中）。
- 967 次 tick failed 的**具体发生时长无法界定**：houseviz 日志无时间戳，只有启动横幅可数（11 次）。
- petweb 曾在 `.logs/petweb.log` 记录 `ValueError: code\app\petweb\petweb does not exist` 崩溃，但 9455 当前在监听；**是否仍周期性崩溃未验证**（未做连续探测）。
- 修复代价为工程量粗估（低=单点路径/常量；中=需要新写或接一条链路），不是排期承诺。
