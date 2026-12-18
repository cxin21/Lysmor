# dsh-lysmor-companion（Lysmor DSH 插件）

> 2026-12-18 更新：早期 v0.1 段落保留作历史；当前功能与部署口径以文末「M7 语音全双工 / 说话对象 / 本地声纹」与 `docs/review/v4-progress.md` 为准。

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
- **本地声纹侧车**：`code/lab/voice/speaker_service.py`（Python 标准库 + 现有 `speaker_lib.py`）。依赖安装：`python -m pip install onnxruntime librosa soundfile`。模型：官方 `Wespeaker/wespeaker-voxceleb-resnet34` 的 `voxceleb_resnet34.onnx`（Apache-2.0，25.3MB）放到 `code/lab/voice/models/wespeaker_resnet34.onnx`。登记阿澈本人声纹：运行 `code/lab/voice/enroll_voice.py` 录 3–5 段，生成 `code/lab/voice/people/voices.npz` + `people.json`（至少一个 `role=owner`）。`models/` 与 `people/` 已在 `.gitignore`，不进仓库。
- **启动**：`python code/lab/voice/speaker_service.py --host 127.0.0.1 --port 8765`（仅允许本机回环地址）；`GET /health` → `{ok:true, available, reason?}`；`POST /verify {audio}` → `{ok:true, score}` 或 `{ok:false, code:'E_SPEAKER_UNAVAILABLE'}`。未登记 people/ 时 `/health` 报 `available:false, reason:no_enrollment`。
- **资源占用（真实模型实测，2026-12-18，合成音频仅测内存/延迟）**：默认线程限制（`OPENBLAS_NUM_THREADS/OMP_NUM_THREADS/MKL_NUM_THREADS/NUMBA_NUM_THREADS=1`、ONNX `intra_op_num_threads=1`/`inter_op=1`，可用环境变量覆盖）下，侧车仅启动 Working Set 23.7MB / Private 13.7MB；首次 `/verify` 后 249.9MB / 230.5MB（冷启动约 2.1s）；10 次后稳定 260.9MB / 248.6MB，稳态 117–133ms。不限制线程时同机（16 核）Private 约 1.2GB、稳态约 237ms（已默认修复）。真人 EER/ROC 未实测；真实外放/AEC 未实测。
- **安装/重载**：本目录已通过 `~/.dsh/profiles/{desktop,web}/node_modules/dsh-lysmor-companion` 符号链接安装；改代码后执行 `node build.mjs`（`src` → `lib`），再按宿主提示重启/重载 DSH 生效。CI（`.github/workflows/check.yml`）已新增 plugin job：`node build.mjs` + `git diff --exit-code -- lib` + `node --test tests/`。
