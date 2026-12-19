# dsh-lysmor-companion（Lysmor DSH 插件）

> 2026-12-18 更新：早期 v0.1 段落保留作历史；当前功能与部署口径以文末「M7 语音全双工 / 说话对象 / 本地声纹」与 `docs/review/v4-progress.md` 为准。
>
> 新机部署、MiMo 语音/自定义音色设置、Live2D 临时测试形象下载地址与许可见 [新机部署说明](../../docs/deploy-new-machine.md)。

单脑原则实现：DSH 内「她」的唯一合法皮。一切对话与数据经 INT-001 桥透传给鱼脑（runtime/fish_runtime/lifekernel/standalone_webchat.py），皮不解析触发词、不落库、不直调 LLM（BR-127/128/E4/E11）。

## 表面清单（对应设计 T-001..T-004 / S-001）
- agent 工具：lysmor_send（NDJSON 流式三段超时）/ lysmor_health（三态灯）/ lysmor_push（seq 游标）/ lysmor_doodles / lysmor_live2d（Live2D 命令控制：action / motion / params / look / reset，见 docs/live2d.md）
- fetch 路由（owner-only，BR-129 禁裸路由）：/api/lysmor/health、/api/lysmor/today-summary、/api/lysmor/send（流式）
- 动态技能：lysmor-companion-snapshot（get() 现调无缓存，读失败降级占位，S-001 契约）
- 通知桥 v1：6s 轮询 /api/push（≥5s 契约），P7 游标：首拉取 last 初始化不回放、失败不推进（at-least-once）

## 安装（宿主侧，需要用户确认后执行）
1. 构建：cd dsh-plugin/lysmor-companion && node build.mjs
2. 安装进 profile：把本目录链接或打包进宿主 profile（desktop profile 的 node_modules），package.json.dsh.bundle.patch 声明 cordis.patch.yml；
   或手工把 cordis.patch.yml 的 insert 行并入 ~/.dsh/profiles/desktop/cordis.patch.yml 并 npm link 本目录。
3. 重启宿主生效。**注意：desktop 是现役宿主 profile，装载会随宿主重启生效，建议用户自行选择时机。**

## 凭据
- FISH_API_TOKEN：设置卡/宿主凭据库（ctx.credentials，scope=plugin/lysmor-companion）或环境变量 FISH_API_TOKEN（探针/无头模式）。
- token 永不进入提示词、URL、日志（T-001..T-004 scope 契约）。

## B1-B8 探针执行手册（最小验证）
- B1 流式路由（QA-005）：装载后对 /api/lysmor/send POST {"text":"你好"} 记录逐帧到达时间戳，断言 t×n→done 分段非一次性到达。需宿主装载。
- B2 WebSocket（QA-006）：registerUpgrade 未在 v0.1 骨架内（仅保留 video WS 代理；旧桌宠 WS 已随桌宠模块移除）。
- B3 iframe（QA-007）：面板卡未在 v0.1 骨架内（INT-009 UI 槽位属 Phase 2）；GUI 限制项，如实标注。
- B4 动态技能（QA-008）：装载后 invoke skill lysmor-companion 两次，改 life_state 后断言第二次 get() 返回新值；断桥断言占位降级。需宿主装载。
- B5 会话续聊（QA-009）：GUI 限制项，如实标注（具身会话在 GUI 可见可续聊需人工验证）。
- B6 followup 并发（QA-010）：Phase 2 项（需 FISH_DISABLE_PROACTIVE=1 互斥契约）。
- B7 通知兜底（QA-011）：GUI/通知面限制项；v0.1 通知桥走 ctx.console.info + 渲染层兜底未接（宿主无通知 IPC，如实标注）。
- B8 树杀（QA-002）：ctx.subprocess 托管未在 v0.1 骨架内（卫星托管属 Phase 3 收编项）；本机探针可用宿主外独立宿主实例验证。

## 已知边界（v0.1 骨架如实声明）
- 工具经 ctx.tools.register 的 name 为 lysmor_*（DSH 工具名规范）；宿主装载后的真实工具可见性由宿主工具面决定。
- fetch 路由 requestBody:'streaming' 已按 rpc.ts:150-178 契约声明。
- 端点发现四步（env→config→supervisor→探测）实现在 src/bridge.js discoverEndpoint()。
- 皮不保存对话事实副本；今日摘要经鱼脑 /api/today-summary（P5 定案数据通道）。

## 桥接逻辑探针证据（probe.mjs，2026-12-14 真跑）

- 结果：**13/13 PASS**（D1-D13，node probe.mjs，exitCode=0）。
- 覆盖：端点发现协议命中（D1）、健康三态灯 green（D2）、today-summary 透传（D3）、NDJSON 流式帧序 t/t/done（D4）、t 帧拼接（D5）、首帧超时 first_frame_timeout（D6，FISH_BRIDGE_FIRST_FRAME_TIMEOUT=2 即 2 毫秒，实测 16ms 抛出）、帧间超时 ndjson_idle_timeout（D7）、push 游标初始化不回放（D8/D9）、发现协议全败报错（D10）、快照渲染含三态灯与今日轮次（D11）、无凭据回环免口令（D12）、env 回退取 token（D13）。
- 超时单位：**毫秒**（Number(env || 默认毫秒值)）；默认 连接 3000 / 首帧 30000 / 帧间 15000 / 总 60000。
- 诊断导出：`import { _probe } from './lib/bridge.js'` 可读实际生效常量；`FISH_BRIDGE_DEBUG=1` 打印逐轮判据到 stderr。
- P3 鱼脑侧 20/20 PASS 见 Temp/lysmor_p3_probe.py（四实例 18793-18796：心跳/判死翻转/today-summary 过滤/token 三来源/403/503 fail-closed）。
- 关键教训（写 mock 时必读）：Node `res.writeHead()` 只准备头**不刷盘**；mock 必须在 writeHead 后 `res.flushHeaders()`，否则头随首个 body write 一起到达，fetch 迟 resolve，首帧超时窗口测不到。真鱼脑无此问题：standalone_webchat.py:1053-1057 在流式写帧(:1059)之前 `end_headers()`，Python wfile 无缓冲，头早于首帧刷盘——bridge「首帧时钟从 fetch resolve 起算」对真脑=测首 token 延迟，语义正确。

## 三态灯语义（QA-015，已真机三场景实证）

- 绿 = 栈活且主动性活（proactive live && !disabled）
- 黄 = 栈活但主动性死（FISH_DISABLE_PROACTIVE=1 / proactive-status 不可读 / 心跳超阈值 90s，FISH_PROACTIVE_LIVE_SECS 可调）
- 红 = 栈死（health 不通，抛错由调用方渲染离线态）

实测：黄实例（FISH_DISABLE_PROACTIVE=1，端口 18797）→ yellow；现役 8791 心跳活 → green；死端口 18999 → throw fetch failed。

## 环境变量开关

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| FISH_BRIDGE_FIRST_FRAME_TIMEOUT | 30000ms | 首帧等待超时（毫秒） |
| FISH_BRIDGE_IDLE_TIMEOUT | 15000ms | NDJSON 帧间超时（毫秒） |
| FISH_BRIDGE_TOTAL_TIMEOUT | 60000ms | 单次请求总超时（毫秒） |
| FISH_BRIDGE_CONNECT_TIMEOUT | 3000ms | 连接超时（毫秒） |
| FISH_BRIDGE_NO_DEFAULT_CANDIDATES | 未设 | 设 1 时跳过发现协议第四步的默认候选端口 [8001,8788,8791,8899]，仅信 env/config/supervisor 三源（收紧发现面） |
| FISH_API_TOKEN / FISH_API_TOKEN_REQUIRE | 未设 | 桥侧鉴权（见 Lysmor 侧 bridge_api.py） |

---

## 会话隔离与绑定（v0.1.1，2026-12-14）

设计要求（m03954）：不介入 Lysmor 的会话必须零注入。

- 未绑定会话：**零提示词注入**（scoped section 对非绑定会话返回空），无人格泄漏。/api/lysmor/* 路由仍可用（owner-only）；agent 工具为全局被动面（宿主无按会话注册工具的 API，工具仅在被调用时生效）。
- `/lysmor`：把当前会话绑定为「她的会话」（再次执行解绑）。绑定后她的状态快照随提示词 scoped 注入（systemPrompt.section order 130，仅本会话可见）。
- `/rational`：**绝对理智模式**（再次执行关闭），任意会话可用。开启后该会话按纯理性任务执行：无情感化表达、无陪伴语气、直接给结论；在她的会话中开启则抑制人格快照、仅保留桥交互提示。
- 状态持久化：`~/.dsh/lysmor-companion/session-state.json`（按 session id）。

### 设计偏差记录（S-001）

S-001 原设计经 skills.registerProvider 全局注册——但 available_skills 目录是全局的，会泄漏进所有会话，违反会话隔离要求（m03954）。已改为 scoped systemPrompt.section（text 函数按会话判定；活体先例：@michengai/dsh-pua 的 section.text 函数式注入）。快照数据由通知桥轮询缓存（≤12s 新鲜度）供同步渲染——section.text 必须同步返回，与 S-001「现调无缓存」语义的偏差一并记录于此。

mock 宿主功能测试（重启前，6 场景全绿）：apply 无抛错 / 未绑定零注入 / 绑定→快照注入含三态灯 / rational 抑制快照 / 跨会话隔离 / 状态持久化。

## 侧边栏 Lysmor 页面设计（v0.2 规划）

见 [docs/sidebar-page-design.md](docs/sidebar-page-design.md)。当前宿主 dsh-client 未发现插件面板注册 API（grep 无命中），属重启后探针项。

## 重启验证清单（宿主重启后在浏览器验证）

1. 新会话输入 `/lysmor` → 应返回「已绑定」提示；再执行一次 → 「已解绑」。
2. 输入 `/rational` → 「绝对理智模式已开启」；后续回复应变纯理性。再执行关闭。
3. 未绑定会话问「你的系统提示里有 Lysmor 相关内容吗」→ 应为无（隔离生效）。
4. 鱼脑运行时（打开入口.cmd 或蹦床自动拉起）在绑定会话问「她现在状态如何」→ 快照应含三态灯与今日轮次。
5. 她的主动消息 → 宿主控制台应出现 `[她的主动消息]` 行（通知桥 6s 轮询）。

---

## v0.1.2（m04013/m04068）：绝对理智三入口 + UI 用户视角化

- **会话框按钮**：输入框坞（conversation.input.dock 槽位）「🧠 理智」按钮，点击切换，会话级隔离，5s 轮询同步；机制照抄宿主 input-trigger/goal 样板（slots.inject + slots.register + runtime CSS）。
- **LLM 自主开关**：新工具 `lysmor_rational_mode`（on/off/status），用户对话里说「开启绝对理智模式」即由 LLM 调用生效；会话身份取自 exec.agent.session.id。
- **状态桥**：webServer 精确路由 `/__lysmor-companion/rational`（notify-me 同源样板，页面可达；只承载提示词开关，无密钥无记忆写入）。浏览器端与桌面端同一套。
- `/rational` 与 `/lysmor` 命令保留。
- mock 宿主功能测试：工具三态 / 桥 GET-POST-切换 / 四场景 section 契约（绑定+理智 / 未绑定+理智 / 绑定+普通 / 纯净零注入）全绿。
- 设计文档：docs/ui-user-perspective.md（用户旅程+状态可见性矩阵+边界声明）。


## v0.3 侧栏「Lysmor」页（2026-12-14）

- **入口**：侧栏新增 Lysmor 图标行（sidebar.panellist id=lysmor order=45）+ main 槽页面（key=lysmor）；机制照抄 @linxin666/dsh-ssh registerSshPanel 样板（slots.inject 两段注册，槽位缺失时页面缺席不拖垮启动）。
- **区块**（docs/sidebar-page-design.md 六区块定稿的前五项）：桥接状态卡（三态灯/心跳/主动开关）· 今日对话卡（轮次+首末摘录）· 她的主动消息时间线（最近 20 条，轮询器缓存）· 快捷操作（理智开关+绑定状态）· 原生面板入口（Hub 8009 四面板链接）。
- **数据源**：新增聚合桥路由 GET /__lysmor-companion/panel（宿主轮询器缓存 health/today/push，页面零直连鱼脑、5s 刷新）；轮询器收到新推送条目同步写入 cache.push（截 20 条）。
- **验证**：node --check + build OK；mock 宿主 5 场景（两路由注册/panel 空缓存 {triState:red}/rational POST 写入/section 契约）全绿；桥探针 14 项 PASS（原 13 项 + 合计行）。
- **待活体验证**（需重启宿主）：侧栏行渲染、main 页挂载、panel 路由带 cookie 同源访问、iframe 链接跳转。

## M7 语音全双工 / 说话对象 / 本地声纹（2026-12-18）
- **已落地**：Stage 1 barge 说话人门（朗读中旁人只短暂 duck，不 suspend/commit；owner/unknown/超时/无 provider 走旧打断行为；`/voice/status` 同步注入、失败 fail-closed）；Stage 2 `voice.speakMaxChars` 每轮朗读预算（默认 800，0=不限；按码点、句末优先截断；写回/记忆保留完整文本；T 线不受限）；Stage 3 本地声纹 HTTP 侧车桥（`POST /__lysmor-companion/voice/speaker/probe` 代理 + 客户端同源 `probeUrl` 内置 HTTP probe + barge 门统一 + `/voice/status` 不下发 serviceUrl/serviceToken）。
- **通话与断句（2026-12-18 体验修复）**：仅保留「她」弹窗里的语音通话 / 视频通话两个入口；旧「相伴」视频舞台里的「说一句 / 按住说话」按钮与 `/video/audio`、`/video/json`、`/video/look`、`/ws/video` 旧 8003 代理已移除。语音与视频通话都走同一条 DSH 语音链路并自动朗读她的回复（普通打字对话不自动朗读）；离开通话（off）才打断朗读。默认静音等待 **1800ms** 才判说完（`voice.asr.silenceMs`，300..10000 可调），单段上限 **30000ms**（`voice.asr.maxSegmentMs`，3000..120000 可调），避免自然停顿被提前提交。
- **声纹与插话判定（2026-12-18 修复）**：声纹 provider=`http` 时，未知/灰区（0.45–0.7）/探测超时一律 fail-closed，不再默认当成「对她说」：只有声纹分 ≥ `matchThreshold`（默认 0.7）或有唤醒词/称呼（「小满」「Lysmor」）才直接放行；非主人直接对她说的话由语义层判定 `her` 后可回应，不再被 `voiceprint-other` 提前封死；语义预算与声纹探测超时默认 600ms（侧车实测 90–254ms，需覆盖冷启动）。播放打断门只对 ≥0.7 允许 suspend/commit，灰区/超时/异常只 duck 后 resume，不打断她；旧 MediaRecorder 回退路径也采集声纹证据。工作插话仍走 gate+admission：work/L1→steer（步骤边界插入当前工作与思考），work/L2 且无工具运行→cancelThenFollowup，stop→cancel，note→inject。注意：`talk.enabled` 默认 false，非工作闲聊路由到 talk 时只回 O4 提示、不会由 W 线回答；需要闲聊也回答时再开启 T 线。
- **配置面板**：`configMeta` 已暴露 `addressee.*`（enabled / semanticEnabled / defaultTarget / modelBudgetMs / minConfidence / bargeGate.enabled / speaker.enabled / provider / serviceUrl / serviceToken(password) / serviceTimeoutMs / matchThreshold / rejectThreshold / probeTimeoutMs）、`voice.speakMaxChars`、`voice.streamSpeak`、`voice.graceMs`、`voice.asr.silenceMs`、`voice.asr.maxSegmentMs`、`playback.concurrency`。`provider` 默认 `none`（不启动侧车、不加载模型、0 额外内存）；设为 `http` 并填 `serviceUrl` 才启用。`serviceUrl` 仅允许本机回环 http/https（`127.0.0.1` / `localhost` / `::1`），不带账号密码、查询串或 hash；不接受重定向。
- **本地声纹侧车**：`code/lab/voice/speaker_service.py`（Python 标准库 + 现有 `speaker_lib.py`）。依赖安装：`python -m pip install onnxruntime librosa soundfile`。模型：官方 `Wespeaker/wespeaker-voxceleb-resnet34` 的 `voxceleb_resnet34.onnx`（Apache-2.0，25.3MB）放到 `code/lab/voice/models/wespeaker_resnet34.onnx`。登记主人本人声纹：运行 `code/lab/voice/enroll_voice.py` 录 3–5 段，生成 `code/lab/voice/people/voices.npz` + `people.json`（至少一个 `role=owner`）。`models/` 与 `people/` 已在 `.gitignore`，不进仓库。
- **启动**：`python code/lab/voice/speaker_service.py --host 127.0.0.1 --port 8765`（仅允许本机回环地址）；`GET /health` → `{ok:true, available, reason?}`；`POST /verify {audio}` → `{ok:true, score}` 或 `{ok:false, code:'E_SPEAKER_UNAVAILABLE'}`。未登记 people/ 时 `/health` 报 `available:false, reason:no_enrollment`。
- **资源占用（真实模型实测，2026-12-18，合成音频仅测内存/延迟）**：默认线程限制（`OPENBLAS_NUM_THREADS/OMP_NUM_THREADS/MKL_NUM_THREADS/NUMBA_NUM_THREADS=1`、ONNX `intra_op_num_threads=1`/`inter_op=1`，可用环境变量覆盖）下，侧车仅启动 Working Set 23.7MB / Private 13.7MB；首次 `/verify` 后 249.9MB / 230.5MB（冷启动约 2.1s）；10 次后稳定 260.9MB / 248.6MB，稳态 117–133ms。不限制线程时同机（16 核）Private 约 1.2GB、稳态约 237ms（已默认修复）。真人 EER/ROC 未实测；真实外放/AEC 未实测。
- **全局通话 / `Lysmor-Sessions` 内置工作区（2026-12-18）**：设计文档见 [docs/design-detached-call-control-2026-12-18.md](../../docs/design-detached-call-control-2026-12-18.md)。通话拆为宿主进程内全局单例控制面（`src/call-hub.js` + `/call/state|start|heartbeat|end`），固定使用内置工作区 `Lysmor-Sessions`，每次新通话强制新建自己的控制会话（显式 `sessionId`），voice↔video 复用，挂断保留；客户端为模块级 `CALL` 单例 + 全局 `HerCallHUD`，切会话/工作区不断线，弹窗理智仍按当前会话、HUD 理智只绑控制会话。控制会话语音经 `/voice/say` 独立分支直接 `sessionController.prompt`（附和忽略/停止取消/其余 queue|steer），不经过旧 gate/branch/Talk，不写用户会话输入框；主动消息与解绑均隔离它。新增 9 个 `lysmor_*` 管理工具（`workspaces_list` / `workspace_create` / `workspace_update` / `sessions_list` / `models_list` / `session_create` / `session_send` / `session_update` / `delegations_list`）供控制会话管理其他工作区与 DSH 会话；创建会话用全新 `sessionId`，指定模型只改该会话 agent（`agent.model.select`），不改全局默认模型。`node build.mjs` 已重建 `lib/`；本轮新增与相关测试全部通过。需重启/刷新桌面宿主加载新 bundle；真实麦克风/多标签页端到端未在本会话自动验证。
- **2026-12-18 追加：全局弹窗与会话控制增强**：
  - 通话中在任意 DSH 会话/工作区常驻**完整全局弹窗**（`HerCallHUD` 升级为 `.lh-global-pop`）：绑定内置工作区 `Lysmor-Sessions` 的控制会话（显示工作区名与控制会话标识），包含她的 Live2D 舞台、状态、相位/时长、语音/视频切换、挂断与控制会话专属绝对理智开关；`shell.overlay` 常驻不随当前会话切换卸载。按会话弹窗在通话中让位隐藏，挂断后恢复。
  - 全局弹窗边框升级为**流动渐变描边 + 内层高光 + 柔光阴影**（`.lh-global-pop::before/::after` + `lh-border-flow`）；从按会话弹窗升级时，`CALL.startCall` 记录旧弹窗矩形 `HER_UI.callOrigin`，全局弹窗用 FLIP/Web Animations 从旧矩形展开到全局位置（约 620ms，尊重 `prefers-reduced-motion`），无起点时用 `lh-global-enter` 入场。
  - 会话控制工具新增 `lysmor_session_update({session, bound?, rational?, takeover?})`（按会话管理 Lysmor 绑定与绝对理智模式；新建会话默认 `bound=true`、`rational=false`；不自动设置/抢占 `__primary`：无主会话时 bound 即 `active:true`，已有别的主会话时默认只绑定为附着会话 `active:false`，仅明确 `takeover:true` 且 `bound:true` 才接管 `__primary`；`bound:false` 清除本会话主会话资格（若它正是主会话）；控制会话不可解绑/接管但可切自己的理智；不改全局默认模型）与 `lysmor_delegations_list()`（监控当前调用会话通过本工具派发的会话任务 + DSH 子代理：优先 DSH 原生 `subagents.listDescendants` 目录，失败回退 `sessionController.list`）。`lysmor_sessions_list` 增加 `primary/active`。工具总数 26（原有 16 + 9 个 DSH 工作区/会话控制与监控工具 + 实时视觉 `lysmor_see`）。
  - 通话控制会话提示词按**执行者 + 调度员**双角色：她可以直接读写文件/改代码/运行命令，也可以通过 `subagent`/`subagent_fork` 派代理、`lysmor_workspace_create`/`lysmor_workspace_update` 管理 DSH 工作区、`lysmor_session_create` 新建会话、`lysmor_session_send` 向已有会话派发任务，并周期性调用 `lysmor_delegations_list` 监控进度、向用户汇报结果/阻塞。
  - **自审补充（DSH 机制）**：保留 `createCallControlToolGuard` 并通过 `ctx.tools.guard` + `ctx.effect` 安装，但按双角色政策不再封锁常规执行工具（`bash/read/write/edit/pwsh/run_code` 等放行，权限边界由宿主工具/审批/沙箱决定）；会话与工作区管理工具仍只允许当前控制会话调用（`E_CALL_CONTROL_ONLY`），防止普通会话/子代理/提示注入跨会话派发或抢占主会话。
  - **2026-12-18 第三轮修复（切会话 Live2D 丢失 / 旁人说话误触发 / 全局弹窗拖拽与边框升级）**：
    - Live2D 改为单例舞台 `LIVE2D_STAGE`（PIXI app/model/canvas 常驻）：DSH 切换会话或重挂 `shell.overlay` 时只把同一个 canvas 重新挂到新 host，不再在 `Live2DView` 卸载时 `model.destroy()`；`lh-canvas` 与动作轮询保持运行。
    - 全局弹窗支持按住拖动（忽略按钮/链接等交互控件；移动 3px 后才 capture，避免破坏双击切换视频），位置写入 `localStorage` 的 `lysmor-global-pop-pos`，切换会话/重挂后恢复并限制在视口内。边框改为注册 `@property --lh-rim-angle` 的 conic 金属流光 + 1.6px 蒙版描边、`backdrop-filter` 玻璃内层高光与分层阴影，拖拽态加深阴影。
    - 本地声纹侧车新增 `POST /diarize`（`code/lab/voice/diarize_lib.py`）：能量 VAD + 谱平坦度/过零率判环境音/噪音片段；句内 1.2s/0.4s 窗口 WeSpeaker 嵌入聚类并按余弦阈值拆分不同说话人；每段与人物档案（legacy `people/voices.npz` + 社交域 `VoiceprintCustody`，只读、仅用已授权 match 的模板）匹配，返回 `owner/ownerScore/profileMatched/personId/speakerLabel`。
    - 插件新增 `/__lysmor-companion/voice/speaker/diarize` 代理与 `/voice/status` 的 `diarizeUrl/diarizeTimeoutMs`。客户端 worklet final 先调用拆分：纯噪音/环境音不送 ASR；每个 speech 片段单独 ASR、单独携带声纹/片段证据交付（`diarized:true` + speakerLabel/personId/segmentStartMs/EndMs）；拆分不可用时回退旧单段链路。
    - 控制会话 `/voice/say` 不再绕过声纹：`controlVoiceprintDecision` 仅放行主人声纹匹配（`ownerScore>=matchThreshold` 且非专人声纹）或文本明确称呼她/唤醒词；旁人、低分、灰区、未知、声纹不可用时一律 `ignored`（drain 不调用 `handleSay`/sessionController.prompt）。
- **2026-12-18 追加（第三轮排障：Live2D 跨会话舞台 / 声纹归属 / 思考相位）**：
  - Live2D 改为**唯一 owner 舞台管理**：`Live2DView` 用 React 托管的稳定 `.lh-stage-host`，`live2dStageRegister/Unregister` 维护多个视图 host，`live2dStagePick` 按 `active` + 优先级（会话 1、全局 10、视频窗 20）选唯一宿主；切换会话/overlay 重挂只重挂同一 canvas，并强制按宿主重新量尺寸、renderer.resize、fit（不再把 canvas 直接挂在 React 会重排的 `.lh-stage` 下，修复切换会话/重渲染后 global 丢形象、会话弹窗头部被裁）。
  - 声纹与说话人归属：侧车 `_load_profiles` 同时读取实际运行数据根 `data/state/social`（快照 + `voiceprints/custody.jsonl`，兼容旧 `runtime/fish_runtime`）与 legacy `people/`；旧主人单模板按登记自相似 `inner_sim` 校准阈值（`inner_sim - 0.05`，下限 0.55，当前 0.68 → 0.63），`_match_vector` 按档案阈值筛选；控制会话门信任侧车 diarized 且 `profileMatched/owner=true` 的结果，其余旁人/未知/灰区仍忽略。
  - 声纹拆分超时：`/voice/status`、`/voice/speaker/diarize` 代理与客户端 `probeDiarizeViaHttp` 的默认超时 3500ms → 8000ms，上限 8000ms → 20000ms（侧车真实 CPU 嵌入延迟高于旧预算会导致回退旧链路）。
  - UI 相位不再卡死：`deliverText` 收到 ignored/backchannel/none 时恢复 `listening` 并提示“听见的是别人的声音/声纹还没确认说话人身份”；fallback ASR 失败/丢弃/空文本与异常也复位聆听；CALL 监控加 25s 思考看门狗（仍在播放时不打断）。
  - 侧车权重/声纹识别精度仍是模型推断，本机未做真人 EER/ROC 校准；本次未重启 DSH 宿主，需刷新/重启加载新插件 bundle。
- **安装/重载**：本目录已通过 `~/.dsh/profiles/{desktop,web}/node_modules/dsh-lysmor-companion` 符号链接安装；改代码后执行 `node build.mjs`（`src` → `lib`），再按宿主提示重启/重载 DSH 生效。CI（`.github/workflows/check.yml`）已新增 plugin job：`node build.mjs` + `git diff --exit-code -- lib` + `node --test tests/`。

### 2026-12-18 通话加固修正口径（覆盖上文历史数值）
- 默认静音断句 `voice.asr.silenceMs` 改为 **800ms**（可配 300..10000ms）；声纹拆分 `addressee.speaker.diarizeTimeoutMs` 默认 **1200ms**、上限 5000ms，超时回退单段 ASR。声纹侧车完全不可用时默认降级放行并标记 `voiceprint-unavailable-open`，严格模式用 `addressee.speaker.failCloseOnUnavailable=true`；明确识别出的旁人/灰区/未知仍拒绝。
- `/call/start` 返回私有 `callToken`，`heartbeat/end/模式切换/控制会话 say/ASR` 校验持有者；第二标签页只能看到“另一标签页通话中”，不能静默加入开麦或结束通话。`state` 不返回 token。`/call/start` 接收 `originSid`，首条控制消息附带来源会话最近 6 条摘要作背景。
- 全局 `/call/*` 控制会话**不启用**旧 `callBranches` 的 Listener/Speaker/Talk/Meeting 分支；改用控制面立即短 ack + 边做边流式朗读 + 轮末控制会话全文入队（不再走旧 96 字 `renderCallSpeech` 短稿；`branchModeFor`/`branchSpeechActive` 对控制会话恒为 false）。
- 客户端补齐 `connecting/degraded` 相位、设备枚举与 `deviceId` 切换、音视频 `onended` 恢复提示、视频权限错误提示、网络与 TTS 流超时；`/voice/status` 返回 `ready/blockers`，未就绪时客户端在开麦前拦截并结束通话。
- 能力边界（R12）：本仓库是“用户 ↔ 本机 AI 伴侣”的语音交互/本地摄像头陪伴，不含 WebRTC、SDP/ICE/TURN、SFU/MCU、来电振铃/接听、多方通话或远程实时视频；主插件视频窗只传本地预览与 Live2D 形象，旧 `code/video` 仅离散 JPEG。若产品需要人对人 RTC，需单独立项引入信令与 RTC SDK。

### 2026-12-19 追加：临时形象 DeepSeek娘 v4z7 与小窗相机取景（覆盖上文相关口径）
- 设计：[Live2D 小窗取景器与 LLM 导演控制设计](../../docs/design-live2d-camera-2026-12-19.md)（第一性原理：弹窗小空间是相机取景框，不是把全身缩进相框；默认 `bust` 上半身近景，LLM 用 `op=camera`/`op=stage` 当导演）。
- 临时形象：`assets/live2d/model/deepseek-niang/` = **DeepSeek娘 Live2D v4z7**（皮套制作 donkyi；人设 @ZipZipPipe；原型“溟月” @上善无形；**CC BY-NC-SA 4.0**，仅本地临时测试、不提交/不进 npm 包、不商用；完整署名与修改说明见 `assets/live2d/NOTICE.md`）。旧 `deepseek-chan` 本地副本已移除。
- 下载：`scripts/fetch-test-avatar.mjs` 从原仓库 Release `v4z7` 拉取 `DeepSeekNiang-v4z7.zip`（约 394MB），校验 ZIP SHA-256 与解压后 moc3 SHA-256，只解压运行时子集（约 195MB：167MB moc3、14 张 4096 贴图、13 个 motion 组、38 个表情），本地生成适配 `model.model3.json`；支持 `--local-zip`、`--force`，重复执行按 moc3 哈希幂等 skip。
- 控制面：`OPS` 增加 `camera`/`stage`：`camera` 支持 `preset=face/bust/half/full`、`zoom 0.6..2.2`、`x/y -1..1`；`stage` 支持 `x/y -1..1`、`scale 0.6..1.6`；可放进 `perform` 编排；`reset` 清表演覆盖并把镜头/站位复位默认 `bust`。`action`/`motion` 兼容当前模型带空格/中文的真实 motion 组；`expression` 接受 canonical 名、中文 label、文件名 stem，统一映射模型 Name；情绪表情映射改为新模型实际存在的表达式。客户端 `live2dStageFit` 以视口尺寸+preset 可见比例计算真实缩放/位移，模型允许被视口裁剪（相机取景框）；`data-lysmor-live2d-*` 暴露状态便于验收。
- 通话提示词已更新：每轮至少一次表演调用；默认保持 `bust` 镜头稳定，叙事需要时才推近/换角度/让角色在框内走近、退后、探边角。
- **本轮真实验证**：`node build.mjs` 成功；`node --test tests/` → **1121 tests / 1120 pass / 0 fail / 1 skipped**；Python `tests` → **564 OK**，`tests_py` → **35 OK**；`npm pack --dry-run --ignore-scripts --json` → **123 files / deepseek-niang 与 deepseek-chan 命中 0**；`fetch-test-avatar.mjs --local-zip ...` 首次安装 + 二次 skip 均通过。真实 Chrome headless 在 252×236 窗加载真实模型/运行库并执行从 `src/client.js` 原样提取的 `live2dStageFit`：`bust` 非背景覆盖率 0.331 / 包围盒 0.75×0.96；`face` 0.477 / 0.97×0.96；`full` 0.143 / 0.48×0.88；`zoom=1.6` 0.469 / 0.96×0.95；`stage(x=0.6,y=-0.3,scale=1.1)` 质心 (180.8,122.2) 相对 `bust` (124.4,135.4) 右移 56.4px、上移 13.2px；`camera(x=0.8,y=0.3)` 质心 (66.8,124.0) 左移 57.6px、上移 11.4px；表情 `smile` 执行返回 true；截图在本地 `.out/live2d-verify/`（忽略未入库）。**未在运行中的 DSH 桌面弹窗手动重载/目视点击验收**；自动测试与同构浏览器渲染不替代真机观感确认。

## 2026-12-19 审计修正与最终验证
- **通话控制硬化**：通话 TTL 到期后 `state/start/heartbeat/handleSay/verifyCallOwner/isControlSession/end` 与工具作用域一律失效；通话结束清除 `control` 标记与 `VOICE_EMOTION/VOICE_INTENSITY/LIVE2D_TURN`；取消失败如实回执 `cancel_failed`（不再回「好，停了」）；停止词支持「取消/取消任务/停止任务/别说了」及唤醒词前缀（如「小满，取消」）；默认 `speaker.provider=none` 且无声纹证据时如实标 `voiceprint-unavailable-open`（`degraded:true`），不冒充 `voiceprint-owner`，严格模式仍拒绝；控制通话里的声学 barge 只停播，是否取消由 `/voice/say` 的说话人/文本分类决定；控制会话缺 `addressee` 按无证据处理（`failCloseOnUnavailable` 仍生效）；控制工具新增 `lysmor_workspace_create`/`lysmor_workspace_update`（目录必须已存在）；管理设置落盘失败返回 `E_STATE_PERSIST` 并恢复内存状态；委派监控按真实 `running` 状态报告，不再把常驻/已完成的子代理误报为 running。
- **语音**：严格校验 `tts.mode`；`design` 的 `styleTag` 真正进入请求；`clone` 只接受 `data:audio/(mpeg|mp3|wav)` 或状态目录内 mp3/wav（≤10MB 近似）；SSE 尾帧/EOF 与 abort 收尾修复；`intensity` 全链路入队/透传；`/voice/status` 如实标 `lowLatency` 仅 preset，其余 `streaming:'compat'`；`preview` 带 prompt 且未指定 mode 时默认 design。
- **Live2D**：已由上方「2026-12-19 追加」节更新为 DeepSeek娘 v4z7 临时形象 + `camera`/`stage` 相机取景协议；仍保留模型感知校验、`priority:0` 拒绝、参数拒绝 null/布尔、口型仅在发声时覆盖、reset/新 perform 取消旧定时器、同参数新动画替换旧动画、新页面首轮轮询不带 `since` 不补播旧命令等修正。
- **视觉**：迟到/错序号/旧失败帧不唤醒等待者、不覆盖新 latest；`clear` 后代际变化使迟到结果不回填；客户端按 pending `seq` 重试抓帧直到成功，非发起标签页不得开摄像头/视频窗，通话切换/结束清理视觉状态，通话条显示 `visionError`；`lysmor_see` 仅当前视频通话控制会话可用，等待预算 15s（覆盖 2.5s 轮询 + 10s 模型超时）。
- **记忆**：tombstone 防回放复活；纠正/归档替换与派生记忆隔离；敏感文本脱敏与问题/第三方过滤；网页聊天纠正支持 `#id` 或唯一查找且诚实报告歧义；独立 memory 循环每 30s 固化。
- **测试/CI**：此前 14 个升级测试文件未接入 `tests/index.js`，现已全部注册；CI 的 lib 漂移检查同时拦截未跟踪的 lib 文件；修复新增测试环境变量/临时配置串扰。
- **本轮验证**：见上方「2026-12-19 追加」节（1121 tests / 1120 pass / 1 skipped；Python 564 OK + 35 OK；npm pack 123 files / 临时模型命中 0；Chrome headless 取景实测）。
- **未在本轮重新实证**：真实视觉模型/摄像头/麦克风、真实浏览器 Live2D 渲染、Windows 桌面宿主重载；自动测试覆盖逻辑/接线/构建，不替代真机体验验收。真实 MiMo 语音已于 2026-12-19 用本机 Key 实测：design 非流式/流式 `ok`、preset 流式 15 分块、TTS→ASR 回传成功；`voicedesign` 实测按整句单块返回（非逐帧），详见 [新机部署说明](../../docs/deploy-new-machine.md) 与 [升级验证记录](../../docs/2026-12-19-lysmor-companion-upgrade-notes.md)。

## 2026-12-19 全量审计整改（E1–E16）最终落地

> 追加记录，覆盖此前“本轮验证/回归数”历史快照；逐项验收与残余风险见 [IMPLEMENTATION-AUDIT.md](../../docs/IMPLEMENTATION-AUDIT.md) §36 与 [audit-remediation-plan-2026-12-19.md](../../docs/audit-remediation-plan-2026-12-19.md) §5。

- **E1/E2 exposure**：默认 `registry/strict`（未绑定/talk/branch 零工具，bound/rational 21 个，control 26 个；legacy 仅显式回退）。per-agent restriction 由适配器 WeakMap 持有并先释放旧 restriction 再按当前 scope 重算 `restrict({allow})`（跳过 `run_code`）；绑定/解绑/primary/control/理性/通话/talk/pre-step/工具执行后重算；无法枚举时退回 guard-only。
- **E3 inlineMarkers**：撤除无效 `agent/assistant-stream` 返回值过滤，改走宿主正式 `llm/stream` waterfall（新增 `src/live2d-inline-outbound.js`，每 text block index 独立解析、交错 delta、block-end/finish/abort flush、权威文本重建）；仅配置请求且钩子安装成功时 `features.inlineMarkers=true`，默认 `enabled=false`；未安装成功时恒 false 并回显 requested（不留假过滤）。
- **E4 voice env**：`resolveVoice(cfg, env=process.env)`；仅 env Key（MIMO_API_KEY / LYSMOR_VOICE_API_KEY）可用时 `keySource=env`，synthesize/streamSynthesize/transcribe/voiceStatus 不再误报缺 Key。
- **E5 lifeviz/gate**：`gate.check` 对回环/远程请求校验 Host/Origin/Sec-Fetch-Site（拒跨源/Origin:null/跨站/DNS rebinding Host/非法凭据路径）；lifeviz `/api/state` 去 `ACAO:*`，恒发 `Vary: Origin`，仅回显回环主机 Origin；无浏览器头的原生调用保持兼容。
- **E6/E12/E13 单一来源**：新增 11 个 `src/exposure/renderers/*` 收编全部模型可见包装/voice 风格/fallback/talk/snapshot/life/memory/social/persona/budget（manifest 实测 26 tools / 63 rules / 27 contexts），业务模块只读数据并 re-export；静态 lint 防回流。sectionMode 记 emitted/hash/version，includeL1 以实际发出前缀为准并在非 primary→primary 补 L1；审计 entryIds 全链路（含 assembler+motion、persona、降级/标题）且只记元数据。
- **E7/E8/E14/E16 Live2D**：animate 非 dryRun 提交在校验入口计数（校验失败也消耗），同一实例同一 turn 最多 2 次（E_ANIMATE_LIMIT），dryRun 只读不计，按 sid/turn 清理；共享纯 clip mixer `src/live2d-mixer-core.js`（Node re-export；`build.mjs` 注入 `lib/client.js`，浏览器只保留应用层；loop/steal 120ms/fade/restore/TTL/事件幂等；E16 seen 有界 tombstone 30s/512、cancel 空参统一、ParamMouthOpenY 文案）；`/live2d/status` 的 director.stateCount 用真实对象键数。各新能力 flags 仍默认关闭（clipMixer=false 等）。
- **E9/E10/E11 通话**：`src/session-state.js` 唯一纯模块（读取只认显式 `__primary` 不自动选举；control 始终 active 不抢 primary；绑定无主成为 primary；解绑 primary 字典序选举或写 `''`；onCallEnded 无主时认领控制会话；/lysmor、/rational、call-tools 共用 sessionView）。控制声纹门只信服务端用 voiceToken 向侧车 `/call/utterance` 的核验结果 + 服务端 social snapshot owner_id；客户端只传 voiceToken+片段上下文，自证字段一律忽略；侧车不可用走既有降级（failCloseOnUnavailable 仍生效），E_UNKNOWN_TOKEN 视为未确认；handleSay 传 AbortSignal，挂断 abort 在途 prompt 并二次校验返回 E_CALL_ENDED，originBriefSent 仅在 prompt 成功且通话仍有效后置位。delegations 有界并发 8、单条 2.5s、整轮 4s 总预算（含 list/listDescendants/state 探测）、TTL 6h/最多 32 owner，onCallEnded 经 registerCleanup 清理控制会话记录。
- **E15 清理与测试脚本**：删除 `compileAgentContext`（src+lib）；删除死模块 `src/presence/expression.js`、`src/presence/lipsync.js`、`src/speech/voiceprint.js`（及 lib 副本）与仅测死码的 `tests/voiceprint.test.mjs` / presence 中 expression+lipsync 用例 / m4-frontend 中两条死预设断言；`audio/capture.js` 与 `barge.js` 因 live 测试仍依赖其作为客户端内联实现的一致性 oracle/驱动，按 E15 条款暂留并登记在审计 §36。根 README 移除已删除的旧桌宠 OBS 叠加节。`package.json` 新增 `test`: `node scripts/run-tests.mjs`（递归显式列出 `tests/**/*.test.mjs` 传给 `node --test --test-force-exit`，不依赖 `tests/index.js` 目录入口避免漏测）。
- **本轮验证（2026-12-19）**：`npm test` 显式 110 文件，结果与残余见 IMPLEMENTATION-AUDIT §36；Python `tests` 591 OK、`tests_py` 35 OK（t3 实跑）。**尚未执行/待主代理**：最终 `node build.mjs` 刷新 `lib/`（`lib/session-state.js`、`lib/client.js` 注入与 parity 断言依赖生成物）；真实 DSH 宿主、真实 Chrome 全页/T1–T20、真实 speaker_service 数据根与模型路由未验收。
