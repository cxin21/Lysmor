# Lysmor code/lab、desktop、tools 与全仓端口盘点（lab-desktop-survey，2026-12-15）
> **文档状态：research（调研，非当前规范/非必做需求）** · 主题归口见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)

> 来源：调研子代理实读源码。与 code-survey/runtime-survey 报告（同目录）互补，本报告聚焦 lab 细节、desktop 门禁细节、tools 全清单与全仓端口表。

## 1) code/lab/ 十个子目录

**asr/ — TA 的耳朵（本地语音识别）**
- `asr/asr_lib.py:1-16` docstring「SenseVoice（sherpa-onnx）为主，faster-whisper 兜底」；`Ears` 类 :63，`transcribe` :103 优先 SenseVoice 16k、失败转 whisper。HTTP 无、页面无。依赖：`lab/asr/sensevoice/model.int8.onnx`+`tokens.txt` (:26-27)、faster-whisper 模型目录 `lab/asr/models` (:29)、pylibs (:30)、CUDA（`%LOCALAPPDATA%/Programs/Ollama/lib/ollama/cuda_v12` :35-38）。

**tts/ — 本地语音合成**
- `local_tts.py:1-11`「本地语音合成（piper），全项目共用」；`synth_pcm/synth_ogg/synth_mp3` (:3-5)；:10「不写 state、不开端口，纯计算」。依赖 piper `zh_CN-huayan-medium.onnx` (:20-21)、ffmpeg (:72,:97)、失败退 edge-tts (:9)。

**voice/ — 免手对话链路 + 声纹**
- `voice_loop.py:1-18` 链路 麦克风→VAD(silero, `models/silero_vad.onnx` :63)→faster-whisper→唤醒词「TA/伴侣/TATA/在吗/小家伙」(:37)→`HER_API` 默认 `http://127.0.0.1:8001/api/send` (:36)→TTS 播放；红线 :9「只有听见和发声是本地模型；回复正文永远来自她」；:17「不开端口」。`speaker_lib.py:1-16` WeSpeaker ResNet34(VoxCeleb) 256 维声纹，模型 `voice/models/wespeaker_resnet34.onnx` (:26)，同人 0.758/异人 0.354 (:10-11)。`check_voice.py:1-13` 认声 CLI（score≥0.75+margin≥0.10→本人）；`enroll_voice.py:1-11` 声纹登记（只存 embedding 不存音频，输出 `people/voices.npz`+`people.json`）。

**wake_test/ — 待机唤醒成本实测**
- `listen_cost.py:1-9` 证明"挂着麦克风等唤醒词"零网络请求 token=0；SR=16000/BLOCK=1600/THRESHOLD=0.012 (:26-28)。

**identity/ — 三票制身份判定**
- `three_votes.py:1-20` 人脸+声纹+在场→谁/什么态度；两票=warm、一票=polite、零票=stranger，「宁可冷淡，不可谄媚」；`decide(VoteInput, cfg)->Decision` (:49)、`attitude_policy` (:93)；`DEFAULTS={face_known:0.45, voice_known:0.75, need_margin:0.08}` (:26-30)。纯库无 HTTP。

**memory_brain/ — 记忆脑外挂**
- `companion_brain.py:1-5`「链接、PPR 扩展、自我表、睡眠总结」；客户端调 Ollama `http://127.0.0.1:11434/api/generate` + MODEL=`qwen3-vl:4b` (:20-21)，embed bge-m3 (:33-34)；只读 `data/livingmemory/livingmemory.db` (:14-15)，写 `data/state/memory_links.db`、`self.json`、`data/logs/memory_eval_cache.npz` (:16-19)。

**companion-app/ — Electron 桌面壳**
- `main.js:1-2`「TA · 桌面 App（Electron 壳）…独立窗口装下整个 Hub」；内部 petServer `srv.listen(0,'127.0.0.1')` 随机端口 (:47)；Hub 客户端 `HUB='http://127.0.0.1:8009'` (:9)；加载 `http://127.0.0.1:<随机>/pet.html`（透明无边框桌宠舞台窗 :55-69，STAGE_H=max(560,min(760,height*0.5))）；**PET_ROOT 硬编码 `'D:\dev\companion-app\petweb'` (:25) 指向开发机外部路径**；`GATE_FILE='data/gate_token.txt'` (:8)；全局快捷键 Ctrl/Cmd+Shift+X (:86-98)。

**haloflux-pet/ — DSH 页面内悬浮窗插件（重要先例）**
- HaloFlux 办公室悬浮窗（六员工+任务看板随对话动）；`lib/index.js:1-11`「参考 dsh-whale-widget…资源走 DSH 自己的 webServer」，`ROUTE_ROOT='/dsh-office'` (:21)，AGENT_SEED 六员工 (:38-45)；`cordis.patch.yml:1-4` insert id=dsh-haloflux-office。**无独立端口**——监听 DSH Host 的 `turn/start`、`turn/end`（`DETAIL.md:22`），经 `/dsh-office/state` 与 `/dsh-office/events`(SSE) 提供，资源走 DSH webServer、只本机回环 (:28)。

**hands/ — TA 的手（受限电脑操作服务）**
- `hands_server.py:2`「TA的手 · 受限电脑操作服务（端口 8010，只监听本机）」；HTTP `127.0.0.1:8010`（PORT :53，`ThreadingHTTPServer(("127.0.0.1",PORT))` :1359-1361）；GET `/health /hand /actions /windows /running /volume`、POST `/hand /stop /resume /do` (:1254-1328)；白名单 APPS 含 zenless=绝区零路径 (:56-75)、NEVER_CLOSE (:80)、急停=创建 `logs/hands.stop` 文件 (:8,:52)、`from gate import get_token`（code/tools/gate.py）(:46)；`hands_client.py:22` BASE=8010；`play_policy.py:1-17` 陪玩策略纯函数。
- 全域 grep 复核：`ThreadingHTTPServer|http.server|uvicorn|run_app` 在 code/lab 下仅命中 `lab/hands/hands_server.py:39,53,1359` ——**lab 里唯一 HTTP 服务就是 hands:8010**。

**pet-figure/ — 桌宠表现层**
- 形象来自开源 Pal-AI-Lab/Coopanion（AGPL-3.0-or-later，`NOTICE-pet.md:3-4`），web/whale 形象包**不随仓库分发** (:6-10)，经配置向导「🎨 素材导入」导入。页面：`pet.html`(:22 iframe `/web/figure-frame.html` sandbox；菜单动作 chat/陪玩 on/off/panic/hide/quit :25-28)、`web/pet.html`(:20 pet-app.js)、`web/dress.html`（换装）、`web/figure-frame.html`(:5-6 沙箱 CSP 只许连形象包目录、postMessage)、`web/overlay.html`(:13 OBS 透明 canvas)。lab 内无服务端——页面由 9455 host_server 提供；`web/pet.js:270` WS `ws://127.0.0.1:8003/ws?sid=pet-desk&pet=1`（连视频 8003 的 ws 做桌宠客户端）。

## 2) desktop/

**app.py 入口流程（main() :870-924，共 977 行）**
1. `os.makedirs(DATA_DIR)`+日志+excepthook :872-875 → 单实例锁 `_single_instance()` :877
2. `_start_fullstack()` :881（一体化门禁）
3. 鱼脑绑定 `_fish_binding()` :883：读 `data/fish_binding.json` mode=external (:737-746)；`_external_fish_ok` 健康则 `LYSMOR_RUNTIME_HEALTH=health_url`（默认 `http://127.0.0.1:8788/api/health` :887）、`LYSMOR_FISH_MODE=external` :889；否则**内嵌** `fish_runtime.start(DATA_DIR, port=LYSMOR_FISH_PORT or 8788)` :894
4. `_start_embedded_hub()` :905；`LYSMOR_REQUIRE_FULLSTACK=1` 时跳过 reference_hands (:909-910)，否则 `reference_hands.start()` 上 127.0.0.1:8010 (:913-916，被占则保留外部 hands)
5. `ctx=DesktopContext(DATA_DIR)` :920 → `create_app` :921 → `_make_loopback_server` 随机端口，`url="http://127.0.0.1:%d/?t=%s"` :922-923 → pywebview `_run_desktop(ctx,url)` :943（无 pywebview 退化浏览器 :928-940）

fullstack 门禁：`_fullstack_healthy` :770-787 探测 8001/api/health、8002/8003/8005/8006/8007 根路径、8010/health 全 2xx-4xx，再 GET 8009/api/status 要求 services≥8 且全 ok (:781-785)；`_fullstack_root` :801-805 要求目录同时有 `open_entry.py` 与 `python/python.exe`；健康则复用并设 `LYSMOR_DISABLE_FISH_RUNTIME=1`/`LYSMOR_DISABLE_EMBEDDED_HUB=1`/`LYSMOR_HUB_URL` (:816-819)；Popen `python.exe open_entry.py --no-browser` 注 PYTHONPATH=pylibs、LYSMOR_DATA_DIR (:843-854)，等 180×0.5s (:858-866)。

**backend/ 13 文件**：api.py:2（路由表 :518-547）、auth.py:1（SQLite+scrypt(n=2^14,r=8,p=1)+salt，DPAPI 会话令牌，30 天自动登录）、chat.py:2（聊天桥接）、checker.py:1（环境检查，不许假绿）、config.py:1、consent.py:2（按账号免责记录）、fish_discover.py:2、fish_onboarding.py:2、fish_runtime.py:2（8788）、live.py:2（只读适配）、reference_hands.py:2（8010）、secure_store.py:1（DPAPI）、services.py:2（只读探测）。

**api.py 30 条端点**：GET `/` :518；静态 `/app.css /app.js /icon.png /boot.mp4` :519-522；`/api/state` :523；POST `/api/auth/register|login|logout|change-password` :524-527；GET+POST `/api/settings` :528-529；GET `/api/services` :530、`/api/live/{kind}` :531；POST `/api/chat/send` :532、`/api/consent` :533、`/api/deepseek` :534、`/api/component` :535、`/api/check` :536、`/api/enter` :537、`/api/quit` :538；GET `/api/onboarding` :539；POST `/api/onboarding/preview|commit|import-encrypted|skip|export-encrypted|stage-candidate` :540-546；GET `/api/onboarding/discover` :545；POST `/api/open` :547。

**ui/index.html 11 个 data-screen**：boot :12 → login :187 → consent :271（「拒绝将退出应用」:276-277）→ fish :345（「没有鱼鱼会从你给的人设词生成记忆、关系、生理初始值和信念」:350-351）→ checks :376（「来自本机真实探测，不会伪造绿灯」:381-382）→ deepseek :424（「密钥只保存在本机」:429-430）→ components :493 → welcome :549 → settings :577 → main :761（六 module-view：chat :829、life :895、video :919、house :970、gallery :1021、services :1044）→ hub :1078。

**SPEC.md 要点**：最高规则 :9-13（不含旧聊天后端源码；聊天由本机 standalone webchat 提供；本机应用锁不是云账号；Key/密码/记忆不上传）；形态 :17-18 Python 3.12 + pywebview(Edge WebView2) + aiohttp 只听 127.0.0.1 随机端口；首启 8 步 :24-31；账号 :35-43；必需项 :54-58（登录+免责+DeepSeek Key；检查必须真实请求不许假绿 :65）；安全边界 :95-101；验收 :105-110。与 DSH 插件关系：`dsh-plugin/lysmor-companion` README.md:62 默认候选端口 `[8001,8788,8791,8899]`（lib/bridge.js:47 同）；插件在 DSH webServer 开 OpenAI 兼容代理 `/__lysmor-companion/llm/v1`，鱼脑 llm_config.json 由插件写入。

## 3) code/tools/ 28 个 .py（**全部无 HTTP 服务**：grep 0 匹配）

| 工具 | 一句话用途 |
|---|---|
| bench_vision.py:1 | 对比视觉模型：谁描述得准、谁更快 |
| check_backup_freshness.py:1 | 检查本地完整备份是否还在/过期（只读） |
| check_memory.py:1 | 记忆库健康检查（只读） |
| check_memory_sync.py:2 | 记忆一致性体检：各通道写入/读出是否同一批 |
| check_scripts.py:2 | 脚本体检：.cmd 必须 CRLF+纯 ASCII，.ps1 必须 UTF-8 BOM |
| check_snapshot_coverage.py:2 | 快照覆盖率：最近 24h 新记忆带 mood_snapshot 比例（只报告） |
| expr_sheet.py:1-8 | 表情表截图：无头 Edge 渲染+PIL 拼图，输出 `data/logs/expr` |
| extract_lines.py:2 | 线稿/骨骼图抽成矢量笔迹 |
| gate.py:1 | TA 各页面共用访问口令（hands_server.py:46 等引用） |
| make_backup.py:1 | 记忆库完整备份+验证+轮换（本地只留一份） |
| make_tls_cert.py:1 | 生成/续签自签证书（装 CA 后 `https://...:8004` 可信，:4） |
| md_to_docx.py:1 | 部署指南 Markdown 转 .docx |
| memory_claim.py:2 | 给记忆标"事实/偏好/推断"（元记忆最小版） |
| memory_growth.py:1 | 记忆库增长与容量体检（只读） |
| memory_ledger.py:1 | 记忆文本账本：证明"一年后没丢过、没被改过" |
| nails.py:2 | 钉子：点名锚+承诺+72h 原话，常驻注入、永不截断、不占召回预算 |
| nightly_brain.py:2 | 夜间记忆脑：建链接→更新自我表→写睡眠总结 |
| peek_memory.py:1 | 只读查看最近写入的记忆条目 |
| persona_daily.py:2 | 每天 04:00：巩固器（账本/叙事）→护栏（幂等/去重/冲突/信念调和） |
| persona_guard.py:2 | 性格记忆冲突护栏 v2 |
| persona_look.py:2 | "看一下"才用视觉模型 |
| persona_play.py:2 | 她自己在电脑上玩：活动库+新鲜度/偏好选择+真执行 |
| recall.py:2 | 轻量记忆召回（不走 livingmemory 钩子的场景） |
| scar_upgrade.py:2 | 疤痕升级：一个数字→一组带记忆的疤 |
| self_emotion.py:2 | Phase D 自我情绪：反思时审视自己并和解 |
| static_safety.py:2 | 静态文件路径安全边界 |
| vitals.py:2 | 生理闸门：任何行为动手之前先看身体 |
| watch_voice.py:2 | 实时盯语音链路 |

## 4) 全仓端口表

**实际 bind/listen（代码内固定端口）**
| 端口 | 服务 | 证据 |
|---|---|---|
| 8001 ⭐ | webchat standalone（老口径；现役默认 8791） | `code/webchat/standalone_server.py:32-33,:246` |
| 8002 | 画廊 gallery | `code/art/gallery_server.py:18-19,:136` |
| 8003 | 陪玩/视频主服务（http，电脑用） | `code/video/server.py:119`（HOST=0.0.0.0 :118）、44 条路由 :4110-4126 起、/ws :4122 |
| 8004 ⭐ | 同一服务的 **TLS 面（iPhone 手机用 https）** | `video/server.py:116` SSL_PORT、:113-115 证书 `data/tls/server.crt|key`、:3897-3901 `_ssl_context`(min TLSv1_2)、:4172 `web.TCPSite(...,ssl_context=...)`；/ca.cer :3904、/mobileconfig :3918；:4166 注释「8003 给电脑用 http，8004 给手机用 https」 |
| 8005 | 生命面板 lifeviz | `code/lifeviz/server.py:23,:517`（bind 0.0.0.0） |
| 8006 | 记忆星图 brainviz | `code/brainviz/server.py:35,:512`（bind 0.0.0.0） |
| 8007 | 大平层 houseviz | `code/houseviz/server.py:52,:1049`（bind 0.0.0.0） |
| 8009 | Hub 总控聚合 | `code/hub/server.py:30-31,:672`（run_app 0.0.0.0） |
| 8010 | TA 的手 hands | `code/lab/hands/hands_server.py:53,:1359`（bind 127.0.0.1） |
| 8014 ⭐ | 屏幕观察 panel_stream（**旧方案，2026-11-20 起默认不再启用**） | `code/video/panel_stream.py:30,:209`；废弃注记 `video/server.py:2263`（但 video 仍有 7 处调用 :2473-2766） |
| 8788 ⭐ | 开源包桌面壳内嵌鱼脑 runtime | `desktop/app.py:894,:902` |
| 8791 | 鱼脑 standalone webchat（现役默认） | `runtime/fish_runtime/lifekernel/standalone_webchat.py:46,:1340`（bind 127.0.0.1） |
| 8898 ⭐ | fish supervisor 控制端口 | `runtime/fish_runtime/supervisor.py:147,:216`（bind 127.0.0.1） |
| 9455 | 桌宠宿主 petweb；OBS overlay 同默认 | `code/app/petweb/host_server.py:25,:258`（bind 127.0.0.1）；`code/app/obs_overlay.py:45,:17` |
| 8090 ⭐ | 一键配置 setup 体检页 | `code/setup/server.py:26-27,:231` |
| 8899 ⭐ | supervisor 托管的 webchat 实例端口（发现口径之一） | `dsh-plugin/lysmor-companion/lib/bridge.js:47` 候选 `[8001,8788,8791,8899]` |
| 11434 ⭐ | Ollama（外部服务，仓库不 bind） | `code/lab/memory_brain/companion_brain.py:20-21`；`desktop/backend/services.py:26` |

**动态/随机端口**：desktop 壳 UI+API（app.py:922-923）；Electron companion-app petServer（main.js:47 listen(0)）；DSH 插件 llm 代理跟随 DSH webServer 端口。

**仅引用、仓库无 bind**：8770（petweb/pet.js:285 WS）、8771（desktop/app.py:384-385 webview origin）、8801（FISH_LOOK_URL 默认，standalone_webchat.py:1199）、9440（app-src/main.js:240 Hub 并存口径）、55210/50060（DSH 实例快照端口）。
