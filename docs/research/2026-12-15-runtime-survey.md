# Lysmor runtime/ + desktop/ 能力盘点（runtime-survey，2026-12-15）
> **文档状态：research（调研，非当前规范/非必做需求）** · 主题归口见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)

> 来源：调研子代理逐文件读源码 + py -3 实测 SQLite + 全仓 grep。所有结论均有 file:line。备份目录 `runtime/fish_runtime.bak-20261214-162918/` 已排除。

## 一、鱼脑 HTTP 接口全表

服务本体：`runtime/fish_runtime/lifekernel/standalone_webchat.py`。HOST=127.0.0.1（:45），PORT=`FISH_STANDALONE_PORT` 否则 **8791**（:46）。ThreadingHTTPServer（:1340），启动即起 3 个守护线程：提醒循环、主动循环、余额循环（:1335-1339）。所有响应带 `Access-Control-Allow-Origin: *`（:1004-1011），OPTIONS 204（:1013-1018）。

### GET 路由（do_GET :1073-1142）
| 路由 | 行为 | 证据 |
|---|---|---|
| `GET /api/health` | `{"ok":true,"mode":"standalone","port":PORT}`，**门控前放行** | :1073-1074 |
| 门控 | 其余路由过 `bridge_api.gate()` | :1075-1077 |
| `GET /api/system-alert` | 读 `data/lifekernel/out/life_health.json`，status≠ok 时附 `ERROR_REPORT.txt` 前 4000 字 | :1078-1095 |
| `GET /api/push?since=N` | 主动消息队列 `data/webchat/push_queue.jsonl` 按 seq 顺序扫，返回 `items[-50:]+last` | :1096-1120（写入 _push_append :747-764） |
| `GET /api/doodles` | 画廊涂鸦配对列表 | :1121-1122（_doodles :957-983） |
| `GET /api/screen` | 立即截屏并返回视觉观察描述 | :1123-1125（_screen_note :876-895） |
| `GET /api/proactive-status` | 主动循环心跳状态 | :1126-1127 |
| `GET /api/today-summary` | 当天对话统计 | :1128-1129 |
| 其余 `/api/*` | 404 | :1130-1131 |
| `GET /avatar.png` `/doodle` | 头像/涂鸦页静态 | :1132-1139 |
| `GET /p/{port}` | 透传代理到本机 8781/8765 | :986-997,:1140-1141 |
| `/` `/img/*` `/art/*` | 静态：首页、贴纸目录、画廊目录 | _static :1023-1062 |

### POST 路由（门控先 :1146-1148）
| 路由 | 行为 | 证据 |
|---|---|---|
| `POST /api/draw` | 触发绘画（子进程 `art/make_art.py`，timeout 900s），返回 `{ok,image,title}` | :1149-1160（_draw_art :898-908） |
| `POST /api/send` | **核心聊天端点**。body `{text, image_b64}`；空则 400（:1172-1173）；记录 LAST_USER 时间（:1170）；带图→存 uploads+视觉描述+食物判定（:1176-1195）；文本关键词触发：摄像头"看看我/看着我…"→GET `FISH_LOOK_URL or 127.0.0.1:8801/look`（:1196-1207）；食物词→尝味（:1208-1210）；"看屏幕/看桌面"→截屏观察（:1211-1214）；"提醒我…"→解析提醒（:1233-1253）；"帮我画…"→绘画分支（:1256-1283）；"纠正/改记忆"前缀→记忆候选只读查询（_memfix :653-685，:1218-1230） | :1161 起 |

### NDJSON 流式响应协议（/api/send 响应）
HTTP chunked + `Content-Type: application/x-ndjson`；每帧 = 长度行 `%X\r\n` + JSON 行 + `\r\n`，结尾 `0\r\n\r\n`。事件类型（:1218-1331）：
- `{"t": "delta"}` — 文本增量（SSE 流 `_stream_reply :376-426` 逐 delta 推）
- `{"error": "msg"}` — 出错；空回复也有专属错误文案且**不落库**（:1301-1312）；异常 push `error[:300]`（:1322-1326）
- `{"img": "文件名"}` — 贴纸（sha256(reply) 选图 :926-936）
- `{"voice": "base64"}` — TTS 语音（edge-tts :939-954）
- `{"art": "/art/xxx"}` — 绘画结果
- `{"done": true, "text": "全文"}` — 清洗后全文汇总（`_clean` 后），随后才 `_save_turn` 写库（:1314，_save_turn :183-197）

**没有 `/api/recall`、没有"注入"路由**——记忆召回只在服务端 `_recall()` 内部完成（:267-303，阈值 0.4/词法弱时 LLM 改写检索词 :202-259）。

### 门控（bridge_api.py，进程内）
- token：env `FISH_API_TOKEN`（:28-29）；`FISH_API_TOKEN_REQUIRE=1` 强制（:32-33）；取值 Authorization Bearer → X-Fish-Token → `?token=`（:43-55）
- `gate()`：强制模式下无服务端 token→503、不匹配→403；**默认模式回环地址（127.0.0.1/::1/localhost）免 token**，非回环需 token 否则 403（:58-80）。插件走 127.0.0.1 默认免鉴权。

### supervisor 模式（runtime/fish_runtime/supervisor.py）
- 配置 `fish_runtime/supervisor.json`：`{services:[{name:webchat, script:lifekernel/standalone_webchat.py, port:8899, health_path:/api/health, env:{FISH_STANDALONE_PORT:8899}}], control_port:8898}`
- supervisor 自身 HTTP（127.0.0.1:8898）：`GET /health|/api/health|/api/status`（:197-201）、`GET /services`（:202-204）、`POST /start|/stop|/restart`（:178-195）
- 守护：每 2s `ensure()`，进程死或连续 3 次健康失败 → `taskkill /T /F` 重启（:89-109,:116-128,:219-229）
- 计划任务入口 `_schtasks_boot.py:1-14`：写日志 + faulthandler + `runpy.run_path(standalone_webchat.py)` → 直启时端口即默认 **8791**。
- **端口全景**：8791=直启/schtasks 默认；8899=supervisor 托管；8788=desktop 进程内嵌实例（desktop/backend/fish_runtime.py:58）；8898=supervisor 控制口。插件对接的 8791 即直启实例。

## 二、内部子系统清单

| 模块 | 职责（一句话） | 关键行 |
|---|---|---|
| `supervisor.py` | 进程守护 + 控制口 8898 | :21,:89-128,:178-229 |
| `standalone_webchat.py` | 8791 服务本体：聊天/召回/贴纸/TTS/绘画/提醒/主动循环/余额监控全部在此 | 全文 1348 行，路由 :1073-1160 |
| `standalone_llm.py` | LLM 配置解析：`llm_config.json` 的 provider_sources；`_derive_from_plain` 向上 5 级找 `config.json` 的 llm 段兜底转 provider 结构——**一键配置写 config.json，鱼脑读侧自动适配** | :25-26,:31-45,:58-100,:122-167 |
| `standalone_prompt.py` | 把 life_state 变成心情 prompt（调 mood_prompt_core，`DafeiyuMood.__new__` 不走 `__init__`） | :36-53 |
| `mood_prompt_core.py` | 1262 行 prompt 核心：词表 :34-119，`class DafeiyuMood:344` | :34-119,:344 |
| `memory_recall.py` | 混合 FTS 召回：三路 `livingmemory_memories_fts`(1.0)/`livingmemory_graph_entries_fts`(0.9)/`memory_atoms_fts`(0.8)，BM25 负 rank 折算，无果逐级降级到 LIKE | :222-229,:231-314 |
| `chat_context.py` | 历史读取/召回包装/身份锚/内核事件注入 | :12-24,:41-55,:58-68,:71-77 |
| `initiative_engine.py` | **只读**决策引擎：drives→intents，阈值 ACTION 0.60/WATER 0.65/FOOD 0.70/REST 0.30 | :57-62,:268-309,:322-333 |
| `initiative_chat_policy.py` | 主动聊天放行闸门：quiet 23-8h、日限 4、间隔 1800s、用户 300s 内说话不打扰、**state_age>300s → `state_stale`** | :11-17,:37-60 |
| `initiative_bridge.py` | gate(action,record,mode)：off/dry/paused/stale_state/no_potential_action；`INITIATIVE_PAUSE` 暂停文件 | :32-38,:49-63,:98-121 |
| `proactive_state.py` | 主动状态 json 读写 + 当日 push 计数 + `engine_decision()` | :22-49,:52-63 |
| `behavior_arbiter.py` | 说话 vs 沉默的随机仲裁（Gumbel+softmax T=0.55），接 outcome 乘数 | :68-96,:100-133 |
| `outcome_tracker.py` | 主动消息→用户回复/超时 600s 的结果分类与日志；**默认关**（`LYSMOR_OUTCOME_ENABLED=1` 才启用） | :28-31,:112-157 |
| `proactive_outcome.py` | 纯函数：classify(REPLIED/IGNORED/INTERRUPTED) + 数值反馈建议表 | :26-64,:67-99,:102-128 |
| `metabolism_budget.py` | 代谢模型**参考实现，未接线**（docstring 自述"不默认接入 runtime"，全仓 0 处 import） | docstring :2-8,:39-95 |
| `kernel_event_queue.py` | 事件 jsonl 队列：`append_event` :18-27 / `read_new` :30-55。**read_new 全仓 0 个调用方**——队列只写不读 | :18-55 |
| `contracts.py` | M0 纯校验：事件/意图/行为/表达 schema 与枚举 | :10-40,:79-231 |
| `http_retry.py` | urlopen 指数退避重试（429/5xx） | :11-33 |
| `_schtasks_boot.py` | schtasks 计划任务拉起入口 | :1-14 |
| `tools/vision_gateway.py` | deepseek-flash 多模态：observe（单飞行请求锁、空 content 自动加倍 max_tokens 重试）、text_chat、health；key 取 env `FISH_VISION_KEY` 或 `data\state\vision_deepseek.key` | :20-29,:143-251,:265-296 |
| `fish_seed.py` | 新鱼种子：LLM 生成人设 JSON→校验→写 `state/persona/*`、relationship、self、**life_state.json（种子期唯一 repo 内 writer，:186）** | :25-106,:114-192 |
| `fish_migrate.py` | 旧→新数据迁移分析器（只读+LLM 报告+confirm 后 copy） | :84-198,:201-262 |
| `fishpack.py` | `.fishpack` 迁移包：export/import/validate + scrypt+AES-GCM 加密 | :22-37,:75-133,:143-237,:240-312 |

## 三、主动性 / 代谢接线现状

**主动循环**（standalone_webchat.py `_proactive_loop :594-650`）：每 30s 一轮 → `engine_decision`（proactive_state.py:52-63 = initiative_engine 只读评估 + chat_policy 放行）→ 不允许则睡 → `behavior_arbiter.choose`（chat vs silent）→ 通过则按 expression 模式生成消息 → `_push_append` 入 push 队列 → 更新 `standalone_proactive.json` → `OutcomeTracker.mark_pending`。启动即 `_bridge.pro_tick` 心跳（:601,:604）。env `FISH_DISABLE_PROACTIVE=1` 可整体关闭（:594）。

**state_stale 证据链（实测成立）**：
1. `initiative_engine.py:345-350`：`state_age_sec = now - state.last_update`（来自 `data/lifekernel/state/life_state.json`）
2. `initiative_chat_policy.py:11-17,37-43`：`MAX_STATE_AGE=300`，超龄 → `{allow:False, reason:"state_stale"}`
3. 实测：life_state.json `last_update=1797236958.7 ≈ 2026-12-14 16:29`，而 `standalone_proactive.json last_tick_at ≈ 2026-12-15 10:50`（循环活着）→ age≈18.4h ≫ 300s → **主动聊天当前全部被 state_stale 拦住，静默循环空转**。

**life_state writer 判定（"无 repo 内 writer"成立）**：全仓 grep 证实——runtime 内只有 initiative_engine（只读，docstring:18 自述"不写"）、webchat/prompt/llm（只读）；`code/` 下 houseviz/hub/lifeviz/video 全部只读；唯一写入是 `fish_seed.py:186`（种子期）与 fishpack 还原（迁移期）。**170 键的大 life_state 由仓库外的原版 Lysmor 主程序写入**（最后写入时刻与备份目录名 `fish_runtime.bak-20261214-162918` 同刻）。`metabolism_budget.py` 未接线，不能补位。

**事件队列**：每条用户消息经 `chat_context.append_kernel_notice`（:166-168）→ `kernel_event_queue.append_event` 写 `data/lifekernel/out/mood_event_queue.jsonl`（现 2889B）；`read_new` 无任何调用方 → **只写不读，无人消费**。`OFFICIAL_WRITER_ARMED` 常量已定义（standalone_webchat.py:67）但 out/ 目录下该文件不存在。

**结果回写**：OutcomeTracker 默认禁用（`LYSMOR_OUTCOME_ENABLED` :28-31）；启用时 pending→用户回复/600s 超时分类（:112-157），`LYSMOR_OUTCOME_APPLY=1` 才把 `proactive_feedback` 事件写 house events；`proactive_outcome.weight_multipliers` 只影响 arbiter 权重（webchat :558-573），不改 life_state。

## 四、数据资产清单（实测）

| 文件 | 内容 | 行数/状态 |
|---|---|---|
| `data/livingmemory/livingmemory.db`(94KB) | 表：documents(id,doc_id,text,metadata,created_at) **15 行**；graph_nodes 0；graph_edges 0；memory_atoms 0；FTS `livingmemory_memories_fts` 15 行、`livingmemory_graph_entries_fts` 0、`memory_atoms_fts` 0 | 记忆库只有 documents 有料 |
| `data/lifekernel/state/standalone_chat.db`(12KB) | messages(id,session_id,role,content,ts) **44 行** | 现役对话库 |
| `runtime/fish_runtime/lifekernel/state/standalone_chat.db` | messages **25 行** | 旧遗留库 |
| `data/lifekernel/state/life_state.json`(3.7KB) | ~170 键：情绪/内稳态/睡眠/月经周期/厨房/Token 余额等；`last_update`=2026-12-14 16:29 | 外部 writer 停更 |
| `data/lifekernel/state/standalone_proactive.json` | `{"last_tick_at":1797303022.3}`≈12-15 10:50 | 主动循环活着 |
| `data/lifekernel/out/mood_event_queue.jsonl` | 内核事件队列 | 2889B，无消费者 |
| `data/webchat/push_queue.jsonl` | 主动消息队列（/api/push 数据源） | 存在 |
| `data/gate_token.txt`(24B) | 页面口令，由根目录 `configure.py:384-387` 写入（:596 空时自动 `token_urlsafe(18)`） | 一键配置产物 |
| `runtime/fish_runtime/livingmemory/` | **空目录** | 数据根在 data/ |
| out/ 目录 | 无 `OFFICIAL_WRITER_ARMED`、无 `life_health.json` | 两个占位未启用 |

`runtime/fish_runtime/supervisor.json` 与 `llm_config.json` 在 runtime 根；`runtime/fish_runtime/logs/behavior_arbiter.jsonl` 有仲裁日志。

## 五、desktop 门禁与 API

**壳**：pywebview(WebView2) + 本地 aiohttp，**非 Electron**（SPEC.md:17-20）。绑定 127.0.0.1 随机端口，URL 带 `?t=api_token`（app.py:920-924）。单实例互斥锁（:161-179）、托盘（:277-326）、窗口状态记忆（:182-234）、消息通知线程——只读监听 `standalone_chat.db` 新 assistant 消息 + `push_queue.jsonl` 新 seq，弹托盘气泡（:459-532）。

**门禁链**（SPEC.md:22-31 + checker.py:560-622）：① 本地账号注册/登录（`auth.py`：SQLite auth.db，scrypt n=2^14 + 盐 :65-69,:182-191；session 令牌只存 sha256 :70,177-179；30 天 TTL :73-74；session.bin = DPAPI 加密自动登录凭据 :84-87,:405-431，DPAPI 失败**显式降级不写明文** :419-431）→ ② 版权/免责声明（`consent.py:9-39` 版本 `lysmor-desktop-1.1` 锁定）→ ③ 环境检查 `checker.check_all`（真实探测不许假绿 :1-4；DeepSeek `GET /models` :160-272；本机 webchat 8788 `/api/health` :52,:285-302；**standalone 可用时聊天项直接过、不需要 Key** :305-310,:441-451；可选 watt/python/ollama/ffmpeg/webview2；fullstack 8 服务 8001-8010 :483-492）→ ④ `checks.ready` → `POST /api/enter`。所有 `/api/*` 过 token 中间件（api.py:99-115，X-Lysmor-Token / ?t=）+ Origin 校验。

**后台 API**（api.py，注册表 :518-547）：`/api/state` :117-131；auth register/login/logout/change-password :133-162,:223-236；settings :164-221（版本 0.7.3）；services :181-183；`/api/live/{life,status,gallery,video}` 只读适配旧 hub(9440)/video(8770) :185-205（live.py:60-137）；**`/api/chat/send` SSE**：登录+consent 必须，text≤4000/image≤12MB，把 webchat NDJSON 逐行转 SSE 纯透传（:250-285；chat.py:24-49）；deepseek 保存（DPAPI 存 key :287-311，config.py:283-322）+ `_sync_fullstack_llm` 同步 fullstack config.json（:30-51）；check/enter/quit/open :327-370；fish onboarding 组 :372-507：discover（磁盘扫描 fish_discover.py:53-95）→ stage（fishpack 导入 :437-450）→ preview/commit（fresh=fish_seed 生成 / existing=fish_migrate 迁移，fish_onboarding.py:132-158）→ export/import 加密包（:452-477，限定 `<data_dir>/onboarding` :474-477）。

**desktop 与 8791/插件的关系**：desktop 自身起的鱼脑是**进程内线程**（fish_runtime.py:58 端口 8788，monkey-patch ROOT/STORE/MEMDB/PROACTIVE_STATE 等常量指向 `data_dir/fish_runtime` :71-82），候选探测 8788/8001（services.py:18-19）——**desktop 不认识 8791**；8791 是 schtasks 直启的独立实例，只有 DSH 插件在用。`fish_binding.json mode=external` 时 desktop 绑定外部实例（app.py:737-756,883-891）。secure_store.py 是纯标准库 DPAPI 封装（:170-283），非 Windows 拒绝明文降级（:121-127）。reference_hands.py 只是 8010 的只读示例服务（:1-10,:58-90）。

## 六、对 DSH 插件的利用建议

插件现状：HTTP 调 8791 的 `/api/send`（NDJSON）。**尚未利用/低利用的接口**：

1. **`/api/push?since=N`**（standalone_webchat.py:1096-1120）——她的主动消息全在这条队列里，插件轮询即可把"她主动说的话"带进 DSH 会话；配合 `since` 游标幂等。
2. **`/api/proactive-status`**（:1126-1127；bridge_api.py:104-139）——`live` 字段（pro_tick 心跳 ≤90s）可做健康面板，`proactive_disabled` 直接暴露 FISH_DISABLE_PROACTIVE 开关状态。
3. **`/api/today-summary`**（:1128-1129；bridge_api.py:142-189）——当天轮次/首末消息统计，零成本做日报。
4. **`/api/doodles` + `/art/*`**（:1121-1122）——她画的画可直接在 DSH 里展示。
5. **`/api/screen`**（:1123-1125）——"看看我的屏幕"类指令可由插件转发。
6. **`/api/draw`**（:1149-1160）——插件侧一键触发绘画（注意 900s 超时）。
7. **`/api/send` 的富事件**：NDJSON 里 `img`/`voice`/`art` 事件（:1290-1321）若插件只读 `t/done` 就丢掉了贴纸、语音、画作；`image_b64` 入参（:1176-1195）支持发图给她看。
8. **文本内建技能**：提醒（"提醒我…" :767-817）、记忆纠正查询（"纠正…" _memfix :653-685，**只读**）、摄像头（:1196-1207）、尝味（:1208-1210）——都是 /api/send 免费附带的。
9. **`/api/system-alert`**（:1078-1095）——外部 writer 掉线时这里会有 ERROR_REPORT，插件可做"她身体数据停更"告警。
10. **supervisor 控制口 8898**（supervisor.py:178-229）——若切到 supervisor 模式，插件可用 `/api/status` `/start` `/stop` `/restart` 做进程管理；现在 schtasks 直启模式下不可用。

**限制与风险**：① 默认回环免鉴权（bridge_api.py:58-80），但若实例带 `FISH_API_TOKEN_REQUIRE=1` 启动，插件必须带 Bearer；② 主动聊天被 `state_stale` 拦死（18h>300s），除非仓库外的原版 writer 恢复写 life_state——插件侧无法解；③ `kernel_event_queue.read_new` 只有 Python API 没有 HTTP 端点，插件若想 tail 用户事件需要加一个路由；④ `/api/send` 空回复会返回 error 且不落库（:1301-1312），插件要处理该分支。
