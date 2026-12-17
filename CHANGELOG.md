## 未发布（2026-12-16）
- 审计处置（2026-12-17，子代理设计对照 3 高 / 5 中 / 5 低）：
  - 高-1 cue id 幂等：`createCueGate` 增 `firedIds`（落盘、24h 剪枝）与 `hasFired`；`applyCueItem` 命中即计 `cue.duplicate` 并拒绝，同 id 重复推送只触发一次。
  - 高-2 让位口径：新增 `lastUserAt`，只在 pre-step 解析到非空用户文本时刷新；`cueGate.check` 只读它，不再用每步都刷新的 `lastActive`。
  - 高-3 延后不丢弃：让位项进 `pendingCues`（同 id 去重、上限 20、10 分钟 / ttl 双过期），`turn-stopping` 与轮询 tick 各 flush 一次。
  - 中-2 未认领 primary 时拒绝投递（`no-primary`），不再按 `lastActive` 猜会话。
  - 中-1 / 3 / 4 / 5（草稿观测、§3.2.4 召回预算与 heat 回写、tier 渲染、L2 gen/cancel）明确标注 P1 未做，设计文档「审计处置」逐条写明原因。
  - 验证：`node --test tests/` = 144/144；Python 272 OK。
- 打断语义对齐 OpenAI Realtime（2026-12-17）：新增 `interruptNote`（`src/index.js`）——被打断后**下一轮一次性**注入「你上次开口只播出去 X 秒就被打断，后面的话没有说出口」，消费即删、10 分钟过期。对照点：OpenAI 用 `conversation.item.truncate` 删除未播部分让模型知道「说到哪」，本设计不改写 DSH session 历史，用一次性提示达成同一目的。`tests/interrupt-note.test.mjs` 1 例（`/interrupt` 写入 → 4.2 秒文案 → 第二次为空）。
- 外系统对照调研（2026-12-17）：新增 `docs/research-external-comparison-2026-12-17.md`——打断对照 LiveKit Adaptive Interruption Handling 与 OpenAI Realtime；主动性对照 Letta Schedules；记忆对照 Graphiti（双时态图）与 MemoryOS（三级存储 + heat）；单脑边界未找到等价实现（自定契约）。含「采纳 / 拒绝 / 待定」6 条与复现方式。
- P0-3 单脑 cue 模型（2026-12-17）：
  - 插件新增 `src/cue.js`：`normalizeCue` 校验 kind / facts / ttl / urgency，`cuePrompt` 生成受控提示，`createCueGate` 做 30 分钟同 key 冷却 + 让位（turn 进行中 / 通话中 / 用户 10s 内刚说话）+ ttl 过期；冷却状态落盘 `cue-state.json`（重启不清零）。
  - 新增 `POST /__lysmor-companion/cue`（本机回环 + Bearer dsh-host-local）与 `GET` 状态；`applyCueItem` 成为推送唯一入口：cue 走 `agent.followup` 由 DSH 会话生成正文，无 `facts` 的旧文本按 legacy 照投并计数；主动轮的账本 `source` 标 `proactive`。
  - 鱼脑侧 `_push_append` 改为写 cue（kind / facts / urgency / ttl / cooldown_key / id，不带正文）；主动决策循环删掉「用自有 prompt 生成正文 + 内容闸门」整段（`_proactive_prompt` / `_proactive_context` / `_proactive_gate` / `_proactive_content_ok` / `_proactive_anchor*` / `_question_quota_left` 及 `_ANCHOR_REJECTS`、`_QMARKS` 一并移除）；提醒改 cue（kind=time）。
  - 测试：`tests/cue.test.mjs` 4 例（含真跑 POST 路由）、`tests/test_cue_push.py` 3 例；`tests/test_proactive_content_gate.py` 随被删函数移除，`tests/test_route_wiring.py` 名单同步。
- P0-9 单脑白名单契约（2026-12-17）：新增 `src/single-brain.js`（SPEAK_SITES W1/W2/W3 + `classifyLlmPurpose`）；代理路由按 `purpose` 判定，dialogue / chat / reply 直接 403 且计 `llmProxy.rejected`，其余按用途计数（未传记 `unspecified`），`llm.stream` 调用带 `purpose` 透传；`tests/single-brain.test.mjs` 5 例做源码契约（llm.stream 唯一、followup 唯一、鱼脑不生成正文，扫描前先剥注释）。
- 记忆渲染与 metadata（2026-12-17）：新增 `src/timefmt.js`（`parseTs` / `relTime` / `stampShort`，相对词只渲染不落库）；`renderMemoryContext` 加硬限 ≤5 条 / ≤600 字符并在超限时显式注明；`renderRecall` 每条带 `[MM-DD HH:MM]`；`readMemoryContext` 注入条数 8→5。鱼脑 `_life_memory_record` 写入 tier / mode / valid_from / valid_to / source_episode_ids / heat / last_access；新增 `code/tools/migrate_memory_meta.py`（幂等，`json_valid` 守卫修掉设计 SQL 对空 metadata 的 malformed JSON），真库 25 行已迁移（备份 `livingmemory.db.bak-metamigrate`），二次运行 0 改动；`tests/timefmt.test.mjs` 5 例 + `tests/test_memory_meta.py` 2 例。
- 活网修复与死代码清理（2026-12-17，`http://127.0.0.1:51020` 实测）：
  - 修 `/cue` body 解析：`readJsonBody` 已返回对象，再 `JSON.parse(String(obj))` 恒得 `[object Object]` → 合法请求永远 400；改为直接用对象并校验空 / 数组，补「POST 真跑」回归。
  - 恢复被整段替换误删的 `FIELD_BASELINE` 与 `_field_audit_update()`（`/api/field-audit` 曾会 AttributeError），保留 `tests/test_route_wiring.py` 守门。
  - 删死代码：`index.js` 5 个未使用 import（CUE_DEFAULTS / renderSnapshot / TTS_MODELS / describeActions / allowedActions）、`bridge.js` 的 `_probe`、`voice.js` 的 `clearVoiceCache`。
  - `lysmor_capabilities` 增加 `cue` 与 `llmProxy` 计数，供活网核对。
  - 验证：`node --test tests/` = 138/138；Python unittest（272 用例）= OK；活网 `/cue` 200（received:1, deferred.ttl:1）、`/llm/v1/health` 200（llm=true, multimodal=true）、`/panel` 401（宿主门禁生效）。
- P0-8 打断三层（2026-12-17）：
  - L1 客户端三段式：首个有声帧 duck（音量 0 + AudioContext.suspend 冻结播放位置、不清队列）→ 连续有声 ≥500ms suspend（起 2s 计时）→ 2s 内静音 resume（200ms 线性恢复）/ 2s 后仍有人说才 commit（清队列 + gen++）。AEC 热身 3s 内不判打断；连续有声 <400ms 视为 backchannel 只 duck；指针/键盘仍是硬取消。
  - 新增 `src/barge.js` 纯状态机与 `tests/barge.test.mjs`（5 例）；client.js 内置等价 `createBargeLocal`，测试比对四个门限常量防双实现漂移。
  - L2/L3：新增 `POST /__lysmor-companion/interrupt`，记 `played_ms`、`cutSpeech` 清未播队列、尽力 `agent.cancel({kind:"user"},{keepInbox:true})`（无 agents 能力时如实 `cancelled:false`）；`assistant_played_ms` 随下一轮账本写入后清除；弹窗提示「已打断（只念到 Xs）」。
  - 回归：`node --test tests/` = 125/125（含 /interrupt→账本端到端 1 例）。未做真机听感/AEC 验证。
- P0 开发（2026-12-16，按 docs/design-final-architecture-2026-12-16.md R13 定稿）第一棒：
  - 依赖收紧与拒载：顶层 inject 收敛为 tools/connection/systemPrompt/commands；llm/attachments/credentials/webServer 改为按需 ctx.get；新增只读工具 lysmor_capabilities 与 /__lysmor-companion/outbox 状态路由。
  - 配置 fail-closed：config.js 新增 readConfigStrict/configFault；解析失败时保存被 409 拒绝且原文件字节不变；保存改 file-lock + 临时文件 fsync + rename（EACCES/EBUSY 重试 3 次）+ 读回校验 + 每次写前 .bak。
  - 理智模式叠加：section.js 新增 RATIONAL_CONTRACT（312 字），理智模式 L1 = 人格卡 + 转述契约 + 理智契约（保留人格）；volatile 只留时间锚与「当前模式」声明；理智轮次照常记账并标 mode=rational。
  - 轮次可靠写入：新增 src/outbox.js（追加式分片 JSONL + fsync + 字节游标 + 4xx dead/5xx 退避重试 + 60 分钟窗口转 poison）；turn_id = trn_+sha1(sid|turn|norm(assistant))[0:16] 作幂等键；鱼脑 /api/turn 按 Idempotency-Key 去重并保留 meta 字段。
  - pre-step 预算与熔断：新增 src/resilience.js；fragment/recall 800ms 总预算（无缓存冷启动 1500ms 一次）、连续 2 次失败熔断 60s、stale cache（24h 过期并在 volatile 标注缓存时间）。
  - primary 会话：session-state 新增 __primary；/lysmor on 认领、--takeover 抢占；非 primary 的已绑定会话零注入、不写记忆、不收主动消息；/lysmor status 显示主会话。
  - 测试：新增 tests/p0.test.mjs（outbox/幂等/窗口过期、预算/熔断/stale、配置 fail-closed）与 primary 注入回归；更新 section/bridge/runtime 既有断言；node --test tests/ = 118/118。

- 通话重做（2026-12-16）：弹窗底部由「点按说话 / 免提 / 视频」改为两个通话入口（语音通话 / 视频通话）+ 绝对理智；通话是一整段连续会话（`callKind` + `callPhase: listening|thinking|speaking` + 时长），麦克风常开、VAD 静音 0.7s 断句、播完回 listening 不释放租约，挂断（按钮 / ✕）统一 `endCall()`；通话中弹窗常驻、显示通话条（相位点 + 文案 + 时长 + 挂断）。
- 视频通话改插件内实现：不再代理 8003 的 `VideoPanel(compact)`；悬浮窗内是她的 Live2D 大画面 + 本地摄像头画中画 + 同一通话音频链路，关窗即停摄像头轨道。

- 语音/视频通话会话互斥：宿主加全局通话租约（单会话持有，TTL 60s + 持有方 8s 续租；别的会话 POST `voice/session-mode` 返回 409），客户端按 `gate.canStart` 禁用弹窗的语音/免提/视频按钮并提示被占，视频窗绑定打开它的会话；新增 `tests/voice-mutex.test.mjs` 与客户端门禁断言。
- 移除桌宠模块（分支只做 DSH 插件）：删掉 `code/app/`（petweb 9455 / Electron 壳 `/app-src` / OBS 叠加 / 桌面启动器）、`code/lab/companion-app`、`code/lab/haloflux-pet`、`code/lab/pet-figure`。
- 同步清理引用：hub 状态里的「桌宠（petweb）」条目与 9455 探测、`check_features.py` 的 9455 检查、`services.ps1` 的 petweb 服务行、`configure.py` 的桌宠素材目录、插件里的桌宠/换装/OBS 面板与 `/pet/json`、`ws/pet`、`media?src=pet` 代理路由。
- 新增 LLM 控制 Live2D 动作：`lysmor_live2d` 工具 + `POST /__lysmor-companion/live2d/action` + `GET /__lysmor-companion/live2d/actions`，客户端 `Live2DView` 轮询并按 motion / 参数预设播放（点头/摇头/歪头/笑/难过/惊讶/害羞/看左/看右）。
- 修 `tests/section.test.mjs` 里对「最新记忆文本长度 ≥4」的写死门槛：最新一条是真实短句（「我醒了」）时假红；改为「非空且出现在摘要里」。
- 测试入口 `tests/index.js` 登记 `live2d-assets` / `live2d` / `live2d-runtime` 三个既有/新增测试文件（此前 `node --test tests/` 通过 index.js 跑，未登记的文件不会被执行）。
- 语音 P1（按句流式朗读）：`voice.js` 新增 `createSpeechSplitter` / `splitSpeechChunks`（首句 12 字门槛、后续 16 字、无标点强制切、代码块整段丢弃、flush 不吞字）；宿主监听 DSH `agent/assistant-stream` 的 text-delta 增量，够一句就入队，`assistant/message` 只作兜底并用 `spokeTurns` 去重（已按句念过的轮次不整条重念）。
- 语音播放器改 `SPEECH.enqueue`（分块追加到同一条 WebAudio 时间线，句间连续、不打断上一句）+ 代际号挡掉打断后迟到的分块；播放队列改用单调 `seq` 游标，`init=1` 首轮只取游标不回放（修掉旧实现按毫秒比较 `at` 会在同毫秒丢句的缺陷）。
- 语音 P2（免提）：本地 RMS VAD（说话门限 0.045 / 她说话时 0.09 并请求 `echoCancellation`），静音 1.2s 自动断句提交、单段封顶 15s、她说完自动继续听；播放中检测到用户说话立刻 `SPEECH.stop()` 清空未播队列。入口是弹窗底部「免提」按钮（`data-lysmor-handsfree`），偏好存 `localStorage: lysmor.herHandsfree.v1`。
- 语音 P2（三态与提交）：`她` 按钮暴露 `data-state=idle|listening|speaking`；ASR 结果经 `useInput` 的 `phase/draft` 驱动提交——输入框忙就等回 `plain`（上限 30s 如实报错）、提交后 1.8s 内草稿未清空则重试（最多 6 次）、草稿里有用户自己打的字时绝不覆盖。
- 新增回归：`tests/voice-split.test.mjs`（6 例句切分）、`tests/voice-stream.test.mjs`（真 apply + 假 assistant-stream 帧 + 真 `/voice/queue` 路由与去重）、`tests/voice-client.test.mjs`（客户端接线契约 4 例）；`tests/index.js` 同步登记。
## v0.9.7-final

- 封存版：移除全仓旧数据目录占位路径，统一为相对 `data/`
- README 标记为参考实现，已停止维护

## v0.9.7

- 修复 `Uninstall-Lysmor.ps1` 缺少 UTF-8 BOM 导致 Windows PowerShell 解析失败
- 安装包排除 `code/webchat/data`、`*.db`、`__pycache__`、`*.pyc`
- 运行时静默异常处理全部改为 debug 日志（47 处）
- 新增发布脚本编码/打包卫生回归测试

## v0.9.6

- 修复记忆召回 FTS5 负 BM25 分数反向；FTS/hybrid 都按相关性排序
- 主动聊天策略增加 state_age_sec 过期阻断（300 秒）
- 状态文件损坏时失败关闭，不再伪装成全 0 触发 rest
- 模型 provider 改为配置解析，不再写死 deepseek/deepseek-flash
- 模型请求增加 429/5xx/网络错误有限重试
- 事件队列保留半行、文件截断自动重置 offset、默认真实时间戳
- outcome pending 增加串行锁，避免并发重复分类
- activity 不再与 seek_food/seek_water/rest 同时放行
- 仲裁器接入最近 outcome 状态、ignored streak、聊天/静默 multiplier
- 抽出 outcome_tracker 与 proactive_state 两个模块
- 第一方测试：92 条；ruff E9/F63/F7/F82 通过

## v0.9.5

- 清污与安全加固：gate token 路径、静态文件边界、HTML 注入、services 绝对路径
- 移除未使用的 code/quarkplus 第三方 vendored 包（约 10.4MB）
- 清理 2.8GB 构建产物，工作区从 2886.9MB 降到 7.8MB
- video 纯函数/字幕/意图/回声拆分，补 characterization 测试
- video/hub/houseviz/lifeviz/brainviz/memoryrhythm/memoryscene 数据根统一到 LYSMOR_DATA_DIR
- 新增 51 条第一方测试、ruff 全量检查、bandit 安全模块扫描
- fullstack 清理后 smoke：8/8 服务，Hub bad=0

## v0.9.4

- 新增本地 token 保护的 `/api/quit`，用于程序化退出（等同托盘退出）
- 退出时由桌面壳停止 fullstack 子进程
- 实测退出后 8001–8010 全部停止，Lysmor 进程退出
- 重试验收：停 8007 后 `/api/check` 自动重启 fullstack 并恢复

## v0.9.3

- 修复全功能栈部分服务掉线时的重试：先停旧栈，再重新启动并等待 8 服务全绿
- 启动健康检查从“Hub 在线”升级为“Hub + 7 个功能服务全部在线”
- 修复 retry 按钮只重读状态、不重启 fullstack 的问题

## v0.9.2

- 桌面版加入 fullstack 启动门禁：fullstack 目录存在时必须成功启动 8 个服务并打开 Hub
- fullstack 失败时禁用内置 Hub/旧聊天 runtime，只显示环境检查/修复页
- 环境检查新增 8 个全功能服务必需项
- 安装器增加 fullstack 自检：失败回滚且不创建/更新快捷方式
- 桌面壳与 fullstack 统一使用安装目录 data 根
- 不再在 fullstack 模式下启动旧 reference hands
- 0.9.2 桌面安装包包含便携 Python 与完整服务

## v0.9.1

- 桌面壳启动时自动拉起 `app\fullstack` 便携全栈，等待 Hub 8009 健康后打开窗口
- fullstack 失败时回退旧“桌面壳 + Hub + 聊天 runtime”
- 桌面安装包 0.9.1 包含完整服务与依赖，体积明显增大
- 仍不包含个人数据、Key、Live2D/背景/语音素材
- 视频功能需要系统 ffmpeg

## v0.9.0

- 新增“便携全功能运行包”：Python 3.12 + 依赖 + Hub/聊天/画廊/视频/生命/星图/大平层/她的手，一键启动
- 修复视频服务的 tts/asr 模块搜索路径
- 修复画廊数据目录支持 `LYSMOR_DATA_DIR`/`LYSMOR_GALLERY`
- 启动清单补入画廊服务
- 0.8.9 桌面安装器保持不变；0.9.0 的完整运行包是独立资产
- 不包含个人数据、Key、Live2D/背景/语音模型

## v0.8.9

- 新增 `docs/代谢与反射弧-v0.8.9.md`：记录有限资源预算、动作成本、outcome 反馈、资源不足功能下降的设计
- 新增 `runtime/fish_runtime/lifekernel/metabolism_budget.py` 纯函数参考模块
- 参考模块默认不接入 runtime，不修改用户数据/生理状态
- 开源包仍不包含记忆、日记、人设数据或私有路径

## v0.8.8

- runtime/fish_runtime 同步行为层：context 主动表达、arbiter 行为仲裁、proactive_feedback 事件
- 开源 runtime 默认 `LYSMOR_OUTCOME_APPLY=0`，不静默改用户生理状态；显式开启后才应用
- 补齐 initiative/contracts/behavior 依赖，runtime 可 import
- 同步 Hub iframe 摄像头/麦克风权限策略修复（app-region 不回归）
- 桌面版本 0.8.8；数据/记忆仍不进入安装包

## v0.8.7

- runtime/fish_runtime 同步当前 standalone webchat / prompt / llm / mood / memory
- 增加 vision_gateway 与相机视觉依赖
- 保持精简依赖下可导入，不引入私有数据/路径

## v0.8.6

- 开源包视频服务同步“主对话直接带原图”：/api/look 只存帧，不再生成 caption
- 视频页离开时通知停止摄像头/麦克风，清理旧 caption 显示
- 保留 runtime 精简可导入版本，未引入私有依赖

## v0.8.5

- 清理开源包 0.6.1–0.8.3 旧安装包/解压目录、构建缓存和 __pycache__
- 修复 check_opensource 的旧架构文本与 Hub 端口检查
- 同步运行时注释、清理旧架构残留；保持 runtime 可导入
- 保留 0.8.4 zip 作为回滚

﻿## v0.8.4

- 修复壳内视频页摄像头/麦克风被 WebView2 拒绝：Hub iframe 增加 camera/microphone/display-capture 权限策略
- 视频页可在 Lysmor 壳内直接打开、录音、打开摄像头
- 保留大平层 3D 内嵌与视频入口
## v0.7.5

- 桌面通知：鱼鱼新回复、主动消息通过托盘气泡提醒，带系统提示音
- 点击通知气泡可唤起 Lysmor 窗口（Windows 托盘 NIN_BALLOONUSERCLICK）
- 新增只读运行状态检查工具 `tools/check_runtime_state.py`
- 源码/安装版基线、重复测试栈隔离与 158 项历史测试产物归档

## v0.7.4

- 增加鱼鱼消息桌面通知监听（普通回复 + push_queue 主动消息）
- 通知气泡/提示音首次构建版本
# 版本历史

## v0.6.0

- 移除旧聊天后端 / 旧 IM 通道依赖，聊天改为本机 standalone webchat
- 配置向导、setup 页、桌面壳不再要求旧聊天后端
- 清理旧聊天后端插件、旧任务、旧启动脚本和旧灾后工具
- 新增 standalone webchat 入口，修复安装器引用、文档/CI 与 Hub/webchat 的旧入口
- 去私有化用户可见文案，补强发布前检查器（工作区/旧架构扫描）

## v0.5.5

- 桌面安装包内置只读的手部参考服务（8010），「她 · 此刻」不再显示空的手部
- 「她 · 此刻」没有本机状态时显示激素/生命参考示例，并明确标注为示例数据
- 安装包附带 `reference/hands` 与 `reference/REFERENCE-INTEGRATION.md`
- `她 · 此刻` 页面随桌面包分发，缺数据时不再 500 或空白

## v0.5.4

- 聊天离线提示改为 iframe 内渲染，避免和加载动画叠加

## v0.5.3

- 修复 Windows 安装器 `Install-Lysmor.cmd` 的 UTF-8 BOM 导致命令行解析错误
- 修复安装完成后自动启动被取消/拦截时误回滚已安装版本
- Hub 默认端口改为开源包端口（聊天 8001、视频 8003、生命 8005 等），聊天不再固定访问 8788
- 聊天服务未启动时显示「聊天服务没有启动」和启动指引，不再显示浏览器 `127.0.0.1 拒绝连接`
- 新增「她 · 此刻」通用参考页，缺少数据时显示说明而不是空白
- 新增 `services/hands` 手部参考服务和 `docs/REFERENCE-INTEGRATION.md` 接入说明

## v0.5.2

- 新增 Lysmor 开机动画：启动时播放官方月牙海浪短片，结束/跳过/视频失败后淡出进入应用
- 支持点击「跳过」或按 Esc 跳过；视频异常不会卡住启动
- 开机动画随桌面安装包内置，不依赖外网

## v0.5.1

- 按用户选择，最终图标采用 D 版：透明月牙海浪标准图
- 恢复 D 版多尺寸 ICO 和透明 PNG；去掉深色圆角底板
- exe、窗口/任务栏、安装器、桌面快捷方式、Web favicon、Hub icon 同步

## v0.5.0

- 图标改为深海军蓝圆角应用底板 + 月牙海浪图形，解决透明图标放在白色任务栏/桌面上时“白边、发糊”的问题
- 边缘做白底去污和预乘 alpha 缩放，16px 下仍保留月牙和底浪轮廓
- exe、窗口/任务栏、安装器、桌面快捷方式、Web favicon、Hub icon 同步
- 本机 8770 Hub icon 同步

## v0.4.9

- 应用图标替换为用户提供的透明月牙海浪标准图：exe、窗口/任务栏、安装器、桌面快捷方式、Web favicon、Hub icon 同步
- 重做多尺寸 ICO，16px 任务栏也保留月牙轮廓
- 本机 8770 Hub 的 icon 同步替换

## v0.4.8

- 免责声明新增“陪玩 / 游戏辅助风险”：明确模拟键鼠、自动化、第三方游戏条款、可能被封号，不能保证不被检测
- 首次声明版本提升到 `lysmor-desktop-1.1`，已有用户重新打开时会再次看到风险说明
- 陪玩页面增加醒目风险提示和“我已阅读并理解风险”确认，未勾选不能开始陪玩
- 同时更新开源包陪玩页与本机 8770 陪玩页
- README 免责声明同步补充游戏辅助风险

## v0.4.7

- 修复：安装器把“已存在但为空的文件夹”误判为陌生目录，报“目标目录已存在，但它不是 Lysmor 安装目录”
- 现在允许：空文件夹、已有 Lysmor 的文件夹、只有 `data/portable.txt/icon.ico/_internal` 的失败/半装目录
- 仍拒绝：里面有任何其他文件的陌生目录，避免误覆盖用户资料
- 错误提示改为“请选择一个新的、空的文件夹（或已有 Lysmor 的文件夹）”

## v0.4.6

- 便携布局：安装目录内有 `portable.txt` 时，账号、日志、窗口状态和内置 Hub 全部收进安装目录的 `data/`，不再分散到 `%LOCALAPPDATA%`
- 安装器默认目录改为其他盘的 `D:\Lysmor`（没有 D 盘时回退 `%ProgramData%`）；桌面只保留快捷方式
- 安装器升级时先暂存 `data/`，安装完成后原位放回，避免升级吞掉账号和日志
- 卸载器保留便携版 `data/`（`-RemoveData` 才删除）
- 桌面上的测试数据目录不再参与运行

## v0.4.5

- 把开源包 Hub 内置进桌面安装包：安装后没有现成 Hub 时，桌面壳自动启动内置 Hub（127.0.0.1:8009）
- 已有 Hub（9440 或 8009）时优先复用，不抢占现有服务
- 桌面壳退出时关闭自己启动的内置 Hub；收进托盘时保留运行
- 内置 Hub 使用独立可写目录 `%LOCALAPPDATA%\Lysmor\hub`，不碰用户数据目录
- 说明：内置的是 Hub UI 与只读本机 API；旧聊天后端/聊天等仍由使用者自己的服务栈提供，不伪造

## v0.4.4

- 系统托盘：关闭窗口收进 Windows 通知区域，不再直接退出
- 托盘左键/双击恢复窗口，右键菜单提供“打开 Lysmor / 退出 Lysmor”
- 托盘图标使用官方月牙图标；托盘不可用时自动回退为正常关闭
- 新增 `pystray` / `six` 运行时依赖

## v0.4.3

- 桌面应用生命周期补齐：单实例运行，第二次启动会恢复并前置已有窗口
- 记住窗口大小、位置和最大化状态，下次打开恢复；越界位置自动回退
- 本机日志：`%LOCALAPPDATA%\Lysmor\logs\desktop.log`，1 MB 滚动保留 3 份
- 未处理异常写入日志并给出可读错误提示，不再直接消失
- 桌面快捷键：`Ctrl+,` 打开设置，`F5` 刷新界面，`Esc` 关闭弹窗
- 设置页版本号与桌面包版本对齐

## v0.4.2

- 应用图标改为月牙与海浪图标：exe、窗口/任务栏、安装器、桌面快捷方式、Web favicon、Hub manifest 同步
- 安装器把 `icon.ico` 一并安装，快捷方式显式引用该图标
- 桌面安装包重新构建

## v0.4.1

- 桌面应用图标更新为官方星芒图标：exe、安装器、窗口标题栏、Web UI favicon 同步
- Hub 开源包 icon 同步更新，manifest/PWA 图标与新应用一致
- 桌面安装包重新构建

## v0.4.0

- 新增 `desktop/` 桌面壳（实验性）：独立窗口、本机账号/密码、DPAPI 自动登录、版权/免责声明、环境检查、设置、安装器与卸载器
- 桌面主界面保留暖滩 Hub：通过本机 iframe 加载，不重做旧功能页；首次启动为注册/登录，随后进入 Hub
- 端口兼容：自动探测 Hub `9440` / `8009`、webchat `8788` / `8001`，同时适配现役栈和开源包默认端口
- Hub 页面同步到 v5 暖滩 UI；补充开源包所需 icon、manifest、无角色占位房间图，并兼容 `/api/ui/command` 空指令
- 安装器：默认 ASCII 安装路径、用户可选择目录、旧版本备份/失败回滚、拒绝陌生目录和目录联接、WebView2 预检
- 安全：会话 30 天过期、改密/退出吊销；DeepSeek Key 仅本机 DPAPI 加密
- 测试：后端 58 个测试通过；干净 profile 注册→声明→检查→enter 全流程通过
- 已知限制：桌面壳不启动 Hub/旧聊天后端；旧聊天后端 需使用者按官方方式自行安装；安装包需 WebView2

## v0.3.8

- 安全：Hub 的「本机免口令」不再相信 `Host` 头（可伪造），改为只看真实 TCP 对端地址；局域网伪造 `Host: 127.0.0.1` 不能再绕过口令
- 安全：写接口（带TA出门等）强制 `Content-Type: application/json` + 同源 `Origin` 校验，挡住本机任意网页的 CSRF
- 安全：带口令打开一次后下发 `HttpOnly; SameSite=Strict` cookie，后续 fetch / iframe / PWA 不再丢口令；Hub 口令与配置里的 `gate_token` 统一兼容
- 安全：`/manifest.webmanifest` 的 `start_url` 不再带口令（清单免鉴权可读，旧写法等于泄露视频口令）
- 修复：Hub 状态卡只列 7 项、缺记忆星图(8006)/大平层(8007)/扫码页(8008)/旧QQ桥(8013)等，用户会以为「服务没接进来」；现在按默认端口补全 12 项
- 优化：`/api/status` 的端口探测改为并发，不再一个个 connect 串行阻塞 Hub
- 修复：`/static/*` 的 SVG/ICO/JPG/WEBP 返回正确 MIME（以前 SVG 是 `application/octet-stream`，浏览器不渲染图标）
- 修复：视频页 `facegaze.js` 默认不再 HEAD 探测不存在的 `/static/face/vision_bundle.mjs`（仓库从不附带该资产，只会刷 404）；想用本地模型把 `LOCAL_FACE` 改 true 即可


## v0.3.7

- 修复：一键配置把 DeepSeek API Key 写成**字符串**，而 旧聊天后端 的 `provider_sources[].key` 是**列表**（可放多把钥匙）——会导致 旧聊天后端 读不到 Key。现在写成 `["sk-…"]`，并在写入前照常备份 `cmd_config.json`

## v0.3.6

- 修复：向导里填**新的数据目录**时，`apply_config` 只写 `config.json`、不创建该目录，导致口令/户型/视频配置静默失败，页面却显示“配置完成”——现在先建目录，建不了会明确报错
- 修复：配置写入失败时（只读盘、Program Files）给出可读提示，而不是一句 `[Errno 13]`

## v0.3.5

- 修复：配置向导刷新或重开页面后，QQ 号 / DeepSeek API Key / 口令被清空、每次都要重填——现在 `/api/defaults` 会回填已保存的 `config.json`（向导「一键应用」后也会立即回填）
- 修复：`一键配置.cmd` 先开浏览器、后起配置服务，第一次打开常显示“连接被拒绝”——改成先起服务、等 2 秒再开页面
- 修复：`scripts/start-all.ps1` 固定睡 3 秒就打开 Hub，机器慢/首次启动时 Hub 还没监听就报“连接被拒绝”——现在最多等 90 秒，超时会提示去看 `logs\8009.err.log`
- 修复：看门狗每次执行都闪一下 PowerShell 窗口——改用 `wscript` 隐藏启动（`code/tools/run_watchdog_hidden.vbs`），计划任务注册同步更新
- 修复：旧聊天后端实例目录探测覆盖家目录与常见系统目录（该历史功能现已随旧后端一起移除）
- 改进：配置服务异常会写 `setup/setup-error.log`（带 traceback），不再只给页面一句“报错”
- 改进：`打开入口.cmd` 首次运行不再被 preflight 的“还没有 config.json”拦住，会直接进配置向导

## v0.3.4

- 新增：桌宠 OBS 直播叠加——`code/app/obs_overlay.py` 提供本地透明背景页面，OBS 里加「浏览器」源指向 `http://127.0.0.1:9455/obs-pet.html` 即可把桌宠叠到直播画面（无需绿幕）
- 新增：桌宠页面支持 `pet-word` 动作消息（提醒到点时会点头）
- 同步：`code/app/petweb/pet.js` 增加「她在做什么」状态气泡（放音乐/翻网页/画画/写字/打游戏…）

## v0.3.3

- 改进：`docs/` 下五个中文文件名改成 ASCII（`setup-checklist.md`、`model-requirements.md`、`login-checklist.md`、`architecture.md`、`ui-design.md`），避免中文文件名在终端、URL、部分编辑器/工具里出问题；文档内容与标题仍是中文
- 同步更新 README、`configure.py` 与文档之间的全部引用

## v0.3.2

- 修复：「自动装机」里 Ollama 下载失败时只显示 winget 的原始报错（`InternetOpenUrl() failed 0x80072efd`），看不懂也照着修不了——现在翻译成「连不上下载源，检查网络/代理，或去 ollama.com 手动装」
- 修复：Ollama 没装上时仍显示「已后台开始拉 qwen3-vl:4b 与 bge-m3」的假成功——现在如实标 ❌「跳过：先装 Ollama」
- 改进：装机结果底部增加汇总行（N 项没装上 / 环境齐了），并在「自动配置完成」里提醒先处理 ❌ 项
- 改进：自动配置结果标注「重写 X 个文件 / Y 处占位符」；为 0 时提示可能已配置过

## v0.3.1

- 修复：全新下载后「生命面板」「记忆星图」「3D 大平层」「QQ 监听」四个模块一启动就报 `ModuleNotFoundError: No module named 'gate'`——它们只从占位符路径（`data\tools`）导入共用模块；现在优先从仓库自带的 `code/tools` 导入，占位符保留给配置向导替换
- 验证：全新克隆 + 独立 venv，Hub(8009)、网页聊天(8001)、生命面板(8005)、记忆星图(8006) 均可访问

## v0.3.0

- 新增：`preflight.py` 装机自检——Python 版本、pip、核心依赖、config.json、ffmpeg 逐项 PASS/FAIL，并直接给出下一步命令
- 新增：`requirements.txt`（核心依赖）与 `requirements-optional.txt`（视频/语音可选），不再需要自己猜装什么
- 改进：`打开入口.cmd` / `一键配置.cmd` 改为纯 ASCII 批处理 + `chcp 65001`，先跑自检再启动；没装 Python 时给出明确的下载地址和「勾 Add to PATH」提示，窗口停住不闪退
- 文档：README 新增「装不上怎么办」对照表（缺 Python / 缺依赖 / 未配置 / 缺 ffmpeg）

## v0.2.4

- 修复：`scripts\start-all` 原来拉起的是 `services\` 下的示例栈，且不含视频服务，容易让人以为「只有控制台能用」；现在统一拉起正式栈（Hub / 网页聊天 / 视频通话 / 生命面板 / 记忆星图 / 大平层）并打开 Hub
- 历史：旧 IM 通道已从本版本移除
- 修复：示例控制台默认端口 8009 → 8010，避免与 Hub 撞端口
- 清理：移除 16 个调试脚本（`code/tools/_tmp_*`）
- 文档：常见问题补「卡片全灰」「QQ / 旧QQ桥 版本」「视频入口」三条

## v0.2.3

- 新增：3 分钟小看门狗——页面服务挂了自动拉起，并周期刷新情绪 / 状态数据

## v0.2.2

- 同步：情绪真实化 Phase A–E（情绪由身体与上下文构造、带惯性、带自我情绪与预期差）
- 新增：思念三源路径、情绪一致性召回、疤痕升级
- 修复：WAL 备份裸拷、PPR 召回崩溃

## v0.2.1

- 新增「学习式检索 Phase 0」shadow 埋点（`code/tools/retrieval_shadow.py`）：在记忆召回决策点记录 query 特征 + 情绪身体状态 + 查回条数，只记不改，为后续「什么时候该查」的门控攒数据
- 埋点挂到 `code/tools/recall.py`（空间 / 主动消息）与 `code/video/server.py`（视频通话召回）

## v0.2.0

- 新增「🧬 身份词 + 一键优化提示词」：只写身份（称呼 / 关系 / 底线），用你自己的 API 把它优化成完整人格提示词，保存为她的身份（`data_dir/video/config.json` 的 persona）
- 历史：旧记忆插件安装说明已移除，记忆改由本机独立服务维护
- 修正：许可口径统一为 AGPL-3.0；移除已删除模块（Pico / 眼镜）的文档引用

## v0.1.9

- 修复：桌宠 / 陪玩唤醒台词按小时取模轮换，可能在夜里说出「早上好」；改为先按时段过滤晨昏问候语

## v0.1.8

- 精简：移除眼镜 / 手机中继 / 视觉眼睛 / 游戏控制 / Pico 等外设扩展模块，聚焦核心伴侣体验
- 清理：删除上述扩展对应的服务与工具脚本；核心服务不再引用原外设端口
- 主入口一直只启动 6 个核心服务，本次同步收敛配置与文档

## v0.1.7

- 修复：夜间反思脚本在「future self」步骤引用未定义函数导致崩溃
- 修复：记忆快照按时间戳保留的逻辑丢失日期，可能误删最新快照
- 修复：钉子账本的原话 / 承诺会重复记录，并过滤误入内容
- 修复：一键体检把按需启动的端口误判为失败
- 修复：视频桥接在共享上下文时未同步钉子账本
- 修复：部分 PowerShell 脚本缺 UTF-8 BOM、部分 .cmd 使用 LF 换行（Windows 下可能异常）
- 调整：示例 IP 改为通用示例值

## v0.1.6

- 修复：从 venv 启动时拉起的服务会弹控制台窗口——改为底层 pythonw + 注入 venv site-packages（无窗口且依赖可用）
- `open_entry.py` 与 `code/app/launch_with_check.py` 同步该修复

## v0.1.5

- 修复：视频服务（`code/video/server.py`）在缺少 `code/video/config.json` 时启动崩溃——改为缺省配置兜底
- 新增 `code/video/config.example.json`（视频服务配置模板）；一键配置时自动复制为 `config.json`
- 入口 `open_entry.py` 现在同时拉起视频服务

## v0.1.4

- 新增桌面入口 `code/app/launch_with_check.py`：启动前可视化体检依赖服务，缺失自动拉起，就绪后打开总入口

## v0.1.3

- README 全面重写（功能特性、快速开始、素材导入、文档索引、目录结构、常见问题）
- 新增 CONTRIBUTING.md、CODE_OF_CONDUCT.md、Issue / PR 模板
- 新增 GitHub Actions 自动检查（Python 语法 + JSON 校验）

## v0.1.2

- 文档表述中性化

## v0.1.1

- **许可证切换为 GNU AGPL-3.0**（全项目统一）
- **新增「🎨 素材导入」**（配置向导内）：一键导入 Live2D 模型（保留文件夹结构）、表情包、视频通话背景、桌宠形象，素材只存本地数据目录
- README / 模型需求清单同步更新素材导入位置

## v0.1.0（首次公开发布）

Lysmor 的第一个公开版本，包含：

- **完整参考实现**：聊天、视频通话、生命面板、记忆星图、3D 大平层、画廊、控制台
- **记忆系统**：文档 + 向量检索 + 图记忆，长期记忆与召回
- **情绪与生理层**：情绪、饥饿、口渴、睡眠、精力等状态驱动
- **灾后复活工具**：打包 / 分片上传 / 换机恢复 / 自检 / 应急包（`tools/nirvana/`）
- **可视化装机向导**：账号清单、自动装机（Python / Ollama / ffmpeg / 模型）、声纹与人脸登记、一键配置与自动体检（`setup/` + `configure.py`）
- **日常入口**：`打开入口.cmd` 一键起服务、自动体检、打开总入口
- **可运行最小示例**：`services/` 下六个小服务，先跑起来感受界面
- **三份清单**：配置清单、模型需求清单、登入清单（`docs/`）

## 规划

- 更多界面与交互细节的打磨
- 记忆检索与情绪模型的更多可调参数
- 部署脚本的跨平台支持

---

*本项目的版本号从 v0.1.0 起算；后续更新记录会持续补充。*
