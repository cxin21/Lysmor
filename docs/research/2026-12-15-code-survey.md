# Lysmor code/ 全量盘点（code-survey，2026-12-15）
> **文档状态：research（调研，非当前规范/非必做需求）** · 主题归口见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)

> 来源：调研子代理实读源码交付，范围为 `code/`、`desktop/`、根目录启动链、顶层 `services/`；`runtime/fish_runtime`（8791）见同目录 `2026-12-15-runtime-survey.md`。所有行号均为实读源码。

## 一、正式栈应用逐条记录

### 1. Hub 总入口（8009，另含运行时控制 8898 代理）
- **入口文件**: `code/hub/server.py:30-31`（PORT=8009，env `LYSMOR_HUB_PORT`）
- **页面/URL**（全部 aiohttp 路由注册于 `code/hub/server.py:627-662`）:
  - `/` → index.html 注入 `__CHAT_TOK__/__VIDEO_TOK__`（`code/hub/server.py:483-489`）
  - `/she` → she.html（`:528-531,:632`）；**`/she.html` 不是路由 → 404**（static_file 只挂 `/static/{name}` `:661`）
  - `/brain/` 与 `/brain/{name}` → `static/brain/`（`code/hub/server.py:588-600,:633,:635`）；`static/brain/` 含 `index.html`(94行,script `/brain/app.js`:92)、`app.js`、`style.css`
  - `/lvb/{name}` → `static/lvb/`（`:571-581,:634`）；lvb/ 内 12 个 JS：anger.js、app.js、cycle.js、digest.js、endo3d.js、fx.js、homeostasis.js、hud.js、live2d-dashboard.js、milieu.js、pulse.js、sick.js、water.js
  - `/runtime` → 内嵌运行时状态页（`:274-333,:644`）
  - static/ 根还有：`she.html`、`sw.js`(27行)、`she-state.example.json`、`house-preview-clean.png`、`icon.png`、`manifest.webmanifest`（ls 实测）
  - 注意：`/manifest.webmanifest` 被注册两次（静态版 `:631` + 动态注入版 `:658`）
- **核心接口**:
  - GET `/api/ping`（`:642`→`:270-271`）
  - GET `/api/status`（`:643`→`:363-379`：并发探测 SERVICES 全端口 + runtime_health + her_state + mem_count + self_ctx + art_n）
  - POST `/api/runtime/{action}`（`:645`→`:349-360` 转发 `127.0.0.1:8898`；health URL `:32-33`）
  - GET `/api/art`（`:646`→`:417-418`）、`/artimg`（`:657`→`:450-458`）
  - GET+POST `/api/camera_source`（`:647-648`→`:430-447` 写 `data/state/camera_source.json`）
  - GET `/api/ops`（`:649`→`:385-414` 读 `data/logs/ops_events.jsonl`）
  - GET `/api/she`（`:650` 代理 8003 `/api/she-state`）、`/api/life`+`/api/state`（`:651-652` 代理 8005）、`/api/brain-stats|graph|recent|node|search`（`:636-641,:653-656` 代理 8006）
  - GET `/api/ui/command`（`:492-494` 恒返 `{"command":None}`）
  - 鉴权：`gate_middleware`（`:121-139`，本机 `:81-86`，写守卫 `:104-118`）
- **数据来源**: `data/state/mood_state.json`（`:37`）、`lifekernel/state/life_state.json`（`:38`）、`data/livingmemory/livingmemory.db` 只读统计（`:39,:186-194`）、`data/art/gallery`（`:40,:197-235` PIL `_ink_ok`）、`webchat/key.txt`（`:41`）、`gate_token.txt`（`:42`）、`data/state/camera_source.json`（`:43`）、`data/logs/ops_events.jsonl`
- **状态线索**: `open_entry.py:31` 注册；`configure.py:41` 端口表；`code/app/launch_with_check.py:97-99` 也注册 8009。依赖 8898 运行时控制口（不在仓库常规栈内）。

### 2. 网页聊天 webchat（8001）
- **入口文件**: `code/webchat/server.py:1-6`（6 行 shim）→ `code/webchat/standalone_server.py:32-33`（PORT 8001，HOST 127.0.0.1）
- **页面/URL**: `/` → `static/index.html`（409 行；fetch `/api/push?since` `:212`、`/api/send` `:234`）；`/doodle` → `static/doodle.html`（87 行；fetch `/api/doodles` `:48`）
- **核心接口**: GET `/api/health`（`standalone_server.py:188-189`）、`/api/push` 恒空（`:190-191`）、`/api/system-alert`（`:192-193`）、`/api/doodles` 恒 `[]`（`:194-195`）、其余 `/api/*` 404（`:196-197`）；POST `/api/send` NDJSON 流式（`:200-241`，图片 `:119-128`，历史 limit 8 `:81-92`）
- **数据来源**: SQLite `code/webchat/data/chat.db`（`:30`）；LLM DeepSeek `/chat/completions`（`:112-147`，key `DEEPSEEK_API_KEY` 或仓库 `config.json` `:50-53`）；persona 读 `data/video/config.json`（`:56-67`）
- **状态线索**: **启动器已弃用本目录**——`open_entry.py:25-27` 注释「两脑归一(QA-016/C3)」、`open_entry.py:32` 直接启动 `runtime/fish_runtime/lifekernel/standalone_webchat.py`；`launch_with_check.py:97-99` 同。仓库自带版是开源兜底。

### 3. 画廊 art（8002）
- **入口文件**: `code/art/gallery_server.py:18-19`（PORT 8002，HOST 127.0.0.1）
- **页面/URL**: `/`、`/index.html`、`/doodle` → `gallery.html`（76 行，fetch `/api/doodles` `:46`）（`gallery_server.py:114-119`）
- **核心接口**: GET `/api/doodles`（`:120-122`，`doodle_list :66-96`）、`/art/<file>`（`:123-130`）；`_ink_ok` PIL 墨迹过滤（`:24-63`）
- **数据来源**: `data/art/gallery` 目录（`:17`，env `LYSMOR_GALLERY`）
- **生成工具（同目录）**: `make_art.py`（ComfyUI `http://127.0.0.1:8188` `:29`、`COMFY_ROOT E:\ComfyUI视频制作\ComfyUI` `:31`、输出 `E:\Comfy-Desktop\ComfyUI-Shared\output` `:38-39`、`ensure_comfy :86-123`）；`sketch2art.py`（8188 `:26`、controlnet `xinsir-scribble-sdxl` `:31`、denoise 0.55、显存守卫 `:125-136`）；`stroke_paint.py`（纯 numpy/PIL 笔画视频 CLI `:172`）；`test_comfy.py`（`:12`）
- **状态线索**: `open_entry.py:30` 注册；`configure.py:39-40` 端口表。**`launch_with_check.py:97-107` 不含 8002**（桌面链启动漏画廊）。依赖外部 ComfyUI（E:\ 盘机器特定路径）。

### 4. 视频通话/陪伴 video（8003 + TLS 8004）
- **入口文件**: `code/video/server.py:119`（VIDEO_PORT=8003）、`:116`（SSL_PORT=8004）、`:113-117`（TLS `data/tls/server.crt|key`，TLS_READY）、`main :4154-4172`（双 site）
- **页面/URL**（路由注册 `code/video/server.py:4111-4152`）:
  - `/` → `static/index.html`（`:3612`）；配套 `app.js`（WS `/ws` `:321`、`/api/voice` `:986`、settings `:1257`、camera_source `:1408`、presence `:1445`、look `:1499`、companion `:415/:423`）
  - `/playalong`（`:3526`）→ `playalong.html`（companion/state `:57`、toggle `:62`、panic `:73`）
  - `/her-notes`（`:3519`）→ `her-notes.html`（GET `:39`、POST `:60`）
  - `/static/live2d/widget2.html`（陪玩窗口，libs `:14-19`，`app.js:1806` 注明陪玩走 widget2）、`preview.html`、`expr-preview.html`、`cert-help.html`（cert 链接 `:32,:101`）
- **核心接口**（handler 行号）: GET `/api/presence`（`:359/:4111`）、`/api/pet-line`（`:3511`）、`/api/her-notes`（`:3533`）、`/api/debug/clients`（`:3570`）、`/api/proactive`（`:3690`）、`/api/history`（`:3694`）、`/api/companion/status`（`:3705`）、`/api/companion/state`（`:2760`）、`/api/screen/state`（`:3741`）、`/api/mood`（`:3854` 代理 8005）、`/api/she-state`（`:3845` 读 `data/state/she_state.json`）、`/api/settings`（`:3936`）、`/api/camera_source`（`:3951`）、`/api/pico_probe`、`/api/pico_look`（`:3955`）、`/panel/frame.png`（`:4069`）、`/api/live2d_arch`（`:4078`）、`/api/look`（`:4089`）、`/cert/ca.cer|ca.mobileconfig`（`:3906/:3920`）；POST `/api/pet-touch`（`:3387`）、`/api/pet-say`（`:3427`）、`/api/voice_enroll/start|cancel`（`:560/:579`）、`/api/chat`（`:3630`）、`/api/voice`（`:3661`）、`/api/companion/flush|toggle|panic`（`:3715/:2806/:2780`）、`/api/screen/watch`（`:3751`）、`/panel/frame`（`:4056`）、`/api/jslog`；WS `/ws`（`:2975`）
- **数据来源**: `data/livingmemory/livingmemory.db` + faiss `livingmemory.index`（`:104-105`）、`data/video/config.json`（persona，`config.example.json` 定义 api_key/api_base/model/voice/owner_name/persona）、笔记写 `_note_append :399`（tag=diary/playalong/manual）、`pending_memories.json`（`pending_store.py:29`，文件锁 `:33-45`）、`bridge.py`（会话桥 + pending `:56,:62,:81,:102`）
- **配套进程**: `panel_stream.py`（PORT **8014** `:30`，MJPEG `/panel.mjpg` `:210`）——**启动链无任何脚本拉起它**
- **状态线索**: `open_entry.py:33`、`configure.py:39-40`、`launch_with_check.py:97-107` 均注册 8003；`launch_video.ps1` 部署版启动脚本（读 `data\gate_token.txt`）。依赖：Live2D 模型文件、TLS 证书、edge-tts/piper。

### 5. 生命面板 lifeviz（8005）
- **入口文件**: `code/lifeviz/server.py`（PORT 8005 区域 `:25-29` 附近；MOOD `data/state/mood_state.json`、LIVE2D=`code/video/static/live2d` 回退 `data/video/static/live2d`）
- **页面/URL**: `/` → `static/index.html`（载 live2d libs `:186-191`）；13 个 JS（anger/app/cycle/digest/endo3d/fx/homeostasis/hud/live2d-dashboard/milieu/pulse/sick/water）+ style.css；`live2d-dashboard.js:41` 模型 `/live2d/companion/model3.json`
- **核心接口**: GET `/api/state`（`server.py:476-485`，CORS *；身体向量 `:400-466`：sick/cycle/激素/执念/梦/scar/胃肠膀胱/表情）；静态映射 live2d/ 前缀（`:490-491`）；gate.guard `:474`
- **数据来源**: `data/state/mood_state.json`、`lifekernel/state/life_state.json`
- **状态线索**: `open_entry.py:34`、`configure.py:40-41`、`launch_with_check.py` 均注册。依赖 Live2D 模型（外部）。

### 6. 记忆星图 brainviz（8006）
- **入口文件**: `code/brainviz/server.py:35`（PORT 8006）
- **页面/URL**: `/` → `static/index.html`；`/app.js`、`/style.css`
- **核心接口**（`:463-489`）: GET `/api/graph`（`:469`）、`/api/stats`（`:472`）、`/api/decay`（`:474`）、`/api/recent`（`:476`）、`/api/search`（`:478`）、`/api/node`（`:481`）、`/avatar.png`（`:490`——**static/ 里无此文件 → 404**）
- **数据来源**: `data/livingmemory/livingmemory.db` 只读（`:32,:39,:44-48`）；衰减参数 import `code/memoryrhythm/rhythm.py`（`:18-23`）
- **状态线索**: `open_entry.py:35`、`configure.py:40-41` 注册。

### 7. 大平层 houseviz（8007）
- **入口文件**: `code/houseviz/server.py:54`（HOUSE_PORT=8007）
- **页面/URL**（`:961-1003`）:
  - `/` → **three.html（3D 版）**（`:966-967`）；`/3d` → three.html（`:990-991`）；`/2d`、`/index.html` → `static/index.html`（2D 版，`:968-969`）
  - `three.html`+`three-app.js`（vendor: three.min.js/GLTFLoader/post 处理链；Live2D 叠层模型 `three-app.js:1972`；`/art/index.json` `:695`）
  - `index.html`（2D：头像 `/static/avatar.png` `:28`——**static/ 无此文件**、背景 `/bg/evening.jpg` `:57`、fetch `/api/house` `:1325`、`/plan.json` `:1353`）
- **核心接口**: GET `/api/house`（`:970-971` 快照）、`/plan.json`（`:972`）、`/art/index.json`（`:974-978`）、`/art/file/`（`:979-984`）、`/bg/{dawn..night}.jpg`（`:985-989`）、`/favicon.ico` 204；POST `/api/house/action`（`:936-942` lamp_on/off 等）、`/api/house/tvframe`（`:942-948` 电视帧→视觉描述）、`/api/house/move`（`:949-955`）
- **数据来源**: `code/houseviz/plan.json`（`:41`，example 同目录）、`move_requests.jsonl`（`:42`）、`data/state/mood_events.jsonl`（`:45`）、`data/video/static/bg`（`:46`）、`data/art/gallery`（`:47`）、`data/state/house-state.json`（`:50`）、mood_state.json/life_state.json/proactive_state.json（`:53-55`）；TICK=2.0/WALK=0.62/HURRY=1.15（`:56-58`）
- **状态线索**: `open_entry.py:181-183` 单独 start house_script 端口 8007；`configure.py:40`；`launch_house.ps1` 存在。依赖 Live2D 模型、avatar.png 缺失。

### 8. 桌宠 PetWeb（9455）
- **入口文件**: `code/app/petweb/host_server.py:25`（PORT 9455，env `LYSMOR_PET_PORT`）
- **页面/URL**（`:237-252`）: `/` → `obs-pet.html`（iframe `/web/figure-frame.html` `:15` + `pet.js` `:37`）、`/figure-frame`、`web/pet.html`（pet-app.js `:20`）、`web/dress.html`（dress.js `:35`）、`web/overlay.html`（overlay.js `:14`）、`web/figure-frame.html`（figure-frame.js `:14`）；web/ 其余：i18n.js+11 语言包、mic.js+mic-worklet.js、speech.js、sound.js、kit/、coo/figure.js、whale/figure.js、stage/ui/looks/hints/drag-row/scale-slider/swap-motion/frame-loop/body-host/appearance.js、dist/dress-dialog.*
- **核心接口**: GET `/api/figures`（`:145`）、`/api/figures/status`（`:149`，importable:false）、`/api/skin` GET（`:198`）/POST（`:153`）、POST `/api/prefs`（`:168`）、ANY `/api/looks`（`:184`）、POST `/api/figures/import|install|remove`（`:202-203,:247-249` **恒 400 不支持**）、GET `/socket` WS（`:206-234`，role=pet|dress|overlay）
- **数据来源**: `data/state/petweb.json`（`:24`）；PACKS 仅内置 `coo` 程序化形象（`:33-50`）；头注 `:4-7`：上游 World 服务端与受版权保护 whale 素材**不在仓库**
- **已知断点**: `web/pet.js:59` fetch `/web/whale/model.json`（缺）；`web/pet.js:285` WS `ws://127.0.0.1:8770/ws`（桌面 pet 桥，仓内无此服务）；`web/speech.js:73` POST `/api/speech`（host_server 无此路由→发音静默失败）；`web/dress.js:551` `/api/figures/import/cancel`（无此路由）
- **状态线索**: **未注册任何启动链**——`configure.py:39-41` 端口表无 9455，`open_entry.py:30-38`、`launch_with_check.py:97-107` 均不启动；`configure.py:151` 仅作为素材目录打包（"pet":("app","petweb","whale")）。
- **同目录旧方案**: `code/app/obs_overlay.py`（57 行，SimpleHTTPRequestHandler 纯静态，默认 --port 9455，无 API）——与 host_server 同端口冲突，是旧式覆盖层。
- **同源实验**: `code/lab/pet-figure/`（AGPL-3.0 Coopanion 派生页集）：`pet.js:57` fetch `/web/whale/model.json`、`pet.js:270` WS `ws://127.0.0.1:8003/ws?sid=pet-desk&pet=1`（**连视频 8003 的 ws 做桌宠客户端**）

### 9. 她的手 hands（8010，双实现）
- **正式实现**: `code/lab/hands/hands_server.py:53`（PORT 8010，只监听本机）；GET `/health:1256` `/hand:1258` `/actions:1261` `/windows:1264` `/running` `/volume:1280`、POST `/hand:1299` `/stop:1316`（急停 flags `hands.stop`）`/resume:1320` `/do:1328-1347`；动作白名单（记事本/计算器等 60+ APPS `:60` 起）；数据源 `data/logs/hands.log`；上游读 `8003/api/companion/state`（`:908`）
- **参考实现（开源骨架）**: `services/hands/server.py:28`（PORT 8010）——GET `/health:68` `/running:70` `/api/state:73`、POST `/do` **恒 501 拒绝**（`:11,:79`）
- **状态线索（关键）**: `open_entry.py:34` 启动的是 **`../services/hands/server.py`（参考占位版）**，不是 `code/lab/hands/hands_server.py`——官方启动链上的 8010 只是不执行真实操作的占位实现。客户端 `code/lab/hands/hands_client.py:22`（BASE 8010）、POST `/do:118`；另调 **8017** `/focus:155` `/play_rule:160` `/mode:169-172`——**全仓无任何 server 监听 8017**（`code/lab/hands/play_policy.py` 是纯函数库 `:29 read_profile,:79 choose`，无 HTTP）。
- **注册**: `configure.py:41,48`（hands 8010）、`launch_with_check.py` 不含。

### 10. 视频面板 MJPEG（8014）
- **入口文件**: `code/video/panel_stream.py:30`（PORT 8014）、`/panel.mjpg:210`（PrintWindow 截屏流）
- **状态线索**: 无启动脚本引用（启动链 7+1 个模块均不含）。仓库内死端口。

### 11. 配置向导 setup（8090）
- **入口文件**: `setup/server.py:26`（PORT 8090，`SETUP_PORT`；只监听本机 `:231-232`）
- **页面/接口**: 单页向导，读 `configure.py:46-48` PORT_KEY 生成端口表单（`:49`）
- **状态线索**: `open_entry.py:156,:190`（无 config.json 时自动打开向导）。

### 12. Desktop 桌面壳（无固定端口：UI 随机回环 + 内嵌 8009 + fish 8788 + 参考 hands 8010）
- **入口文件**: `desktop/app.py`（977 行；aiohttp 后端 + 原生窗口；单实例互斥 `:63 _MUTEX_NAME`；数据根 `%LOCALAPPDATA%\Lysmor` 或 portable.txt 同目录 `:43-49`；APP_VERSION 0.9.7 `:46`）
- **页面/URL**: 单 SPA `desktop/ui/index.html`（1145 行，11 个 screen：boot/login/consent/fish/checks/deepseek/components/welcome/settings/main/hub，`:12,:187,:271,:345,:376,:424,:493,:549,:577,:761,:1078`）；`app.js`(3296行)/`app.css`/`boot.mp4`/`icon.png`；路由注册 `desktop/backend/api.py:518-547`
- **核心接口**（api.py）: GET `/api/state:523`；POST `/api/auth/register|login|logout|change-password:524-527`；GET+POST `/api/settings:528-529`；GET `/api/services:530`（只读探测）；GET `/api/live/{kind}:531`（kind=life/status/gallery/video，`:185-205`——分别代理 hub `/api/life`、hub `/api/status`、hub `/api/art`、video `/api/companion/state`，`live.py:60-128`）；POST `/api/chat/send:532`（转发 webchat，`chat.py`）；`/api/consent:533`；`/api/deepseek:534`；`/api/component:535`；`/api/check:536`（真实环境检查，`checker.py` 不允许假绿）；`/api/enter:537`、`/api/quit:538`；onboarding 8 条 `:539-546`（fresh/existing 迁移，`fish_onboarding.py`）；`/api/open:547`
- **数据来源**: `auth.db` 本机 SQLite（`auth.py:61`，密码哈希+会话 expires_at 迁移 `:17-19,:240`）；`consent.py`（CONSENT_VERSION lysmor-desktop-1.1）；`secure_store.py`（DPAPI 394 行）；服务探测 `services.py:13-22`——**开发机双端口并存**：hub 候选 `9440`/`8009`（`:14`）、webchat `8788`/`8001`（`:15`）、video `8770`（`:20`，dev 机现役端口；`live.py:6-7` 候选 8770→8003）、ollama 11434
- **内嵌组件**: 内嵌 Hub（已有 hub 则不重复起，`app.py:556-600`，端口 `LYSMOR_EMBEDDED_HUB_PORT` 默认 8009 `:569`）；内嵌 fish_runtime 8788（`app.py:894`，`fish_runtime.py:22-30` 找 `runtime/fish_runtime/lifekernel/standalone_webchat.py`）；参考 hands demo 8010（`reference_hands.py:PORT=8010`）；UI 回环端口随机（`app.py:99`）
- **状态线索**: 独立安装链 `desktop/install.ps1`、`build.ps1`、`package.ps1`、`release/Install-Lysmor.cmd|ps1`；`ui/app.js:2655` 硬编码 fetch `http://127.0.0.1:8788/api/push`、`:2684` `/api/chat/send`

### 13. 顶层 services/ 开源骨架栈（7 个最小实现，非现役栈）
- `services/webchat/server.py:166`（8001）、`services/gallery/server.py:154`（8002）、`services/life/server.py:219`（8005）、`services/brain/server.py:134`（8006）、`services/house/server.py:123`（8007）、`services/hands/server.py:28`（8010 占位）、`services/console/server.py`（8010——注释自认"独立于正式栈，别和 Hub 8009 撞"，`/api/overview:133`；**与 hands 默认端口同为 8010，三方撞口风险**）
- 每个为独立 ThreadingHTTPServer 骨架 + static/index.html+app.js+style.css + 自带 data/；仅 `services/hands` 被 open_entry 挂进启动链。

## 二、lab 实验目录清单（code/lab/）

| 子目录 | 用途 | 入口 | HTTP |
|---|---|---|---|
| asr | 语音识别库：SenseVoice(sherpa-onnx) 主 + faster-whisper 兜底（`asr_lib.py:1-19`，模型 `sensevoice/model.int8.onnx`） | 库 | 无 |
| tts | 本地合成库 piper `zh_CN-huayan-medium.onnx`（`local_tts.py:14`），synth_pcm/ogg/mp3，需 ffmpeg，失败退 edge-tts | 库 | 无 |
| voice | 麦克风闭环 CLI：`voice_loop.py:36` POST `8001/api/send`（LYSMOR_HER_API）、唤醒词"TA"；`enroll_voice.py:40` 声纹登记 CLI；`check_voice.py` | CLI | 无（客户端） |
| wake_test | 待机唤醒成本实测，零网络（`listen_cost.py:1-10`） | CLI | 无 |
| identity | 三票制（人脸+声纹+在场→态度）纯库（`three_votes.py:1-30`） | 库 | 无 |
| memory_brain | 记忆脑外挂：链接 PPR + 自我表 + 睡眠总结；Ollama `11434/api/generate` qwen3-vl:4b、`/api/embeddings` bge-m3；写 `data/state/memory_links.db`+`self.json` | 库/CLI | 无（HTTP 客户端） |
| companion-app | Electron 桌宠壳 `main.js`（368 行）：内置静态服务起 pet.html；fetch 8003 `/api/companion/state:117` `/api/pet-line:123` `/api/mood:129` `/api/chat:151` 均带 ?t=token；`setup.ps1` | Electron | 客户端 |
| haloflux-pet | DSH 插件补丁 `plugin/cordis.patch.yml`：insert `dsh-haloflux-office` 配置块（无代码） | 配置 | 无 |
| hands | 见 §9（8010 双实现 + hands_client + play_policy 纯库） | 服务 | 8010（客户端调 8017） |
| pet-figure | AGPL-3.0 Coopanion 派生桌宠页集（连 8003/ws） | 静态页 | WS 客户端 |

## 三、memory / dialogue / tools

- **`code/memoryrhythm/rhythm.py`**（343 行）：艾宾浩斯拟人化遗忘 CLI（`--apply`/`--explain`）；硬规矩 importance≥0.7 不碰、6h 新记忆不衰减（docstring `:1-30`）。操作 livingmemory.db，写前备份。
- **`code/memoryscene/`**：`make_scenes.py`——碎片记忆按 topics 聚成场景卡 Markdown，写 `data\memoryscene\scenes\`+`index.json`，只读 DB（`:1-17,:28-31`）；`TREE.md` 说明文档。CLI，无 HTTP。
- **`code/dialogue/channel_spec.py`**（129 行）：统一对话口径纯字符串库——CHANNELS{webchat/video/pico/...} 各模式 max_tokens/max_chars/max_lines/overlay（`:14-50`），导出 `overlay()/limits()/detect_channel()`；被 video/server.py 导入。
- **`code/tools/`（29 文件）**：共享库 `gate.py`（页面口令，本机免/局域网 ?t=）、`static_safety.py`（路径安全）；记忆运维 CLI：`check_memory`、`check_memory_sync`、`check_snapshot_coverage`、`memory_growth`、`peek_memory`、`make_backup`、`check_backup_freshness`、`memory_ledger`（SHA256 账本防篡改）、`memory_claim`、`recall`、`nightly_brain`；人格/生理 CLI：`persona_daily`（04:00 串联 consolidate→reflect→guard→self_emotion→scar_upgrade→she_state→check_snapshot_coverage）、`persona_guard`、`persona_look`、`persona_play`、`self_emotion`、`scar_upgrade`、`vitals`（fail-open 读 `8005/api/state`）；生成/辅助：`bench_vision`、`expr_sheet`（Edge 截图→`data/logs/expr`）、`extract_lines`、`make_tls_cert`（自签 CA→8004 证书）、`md_to_docx`、`nails`（钉子锚点常驻注入）、`watch_voice`；部署：`pico_deploy.ps1`+`pico_check.md`。

## 四、启动链与端口注册总览

- **`configure.py:39-41`（端口唯一登记处）**: chat 8001 / gallery 8002 / video 8003 / video_https 8004 / life 8005 / brain 8006 / house 8007 / hub 8009 / hands 8010（PORT_KEY `:46-48`）——**无 9455 petweb、无 8014、无 8017、无 8898**
- **`open_entry.py:30-38` MODULES（7 项）**: Hub=`code/hub/server.py`、网页聊天=`../runtime/fish_runtime/lifekernel/standalone_webchat.py`、画廊=`code/art/gallery_server.py`、视频=`code/video/server.py`、生命面板=lifeviz、记忆星图=brainviz、她的手=`../services/hands/server.py`（**参考占位版**）；house 单独 `:181-183` 起 8007；无 config.json 时 `:156,:190` 起 setup 8090
- **`scripts/start-all.ps1`**: → open_entry.py，读 config.json ports.hub + gate_token，最多等 90 秒（`start-all.ps1:41-50`）；`start-all.cmd` 双击入口
- **`code/app/launch_with_check.py:97-107`（桌面链 6 项）**: Hub 8009 / fish 网页聊天 / 视频 8003 / 8005 / 8006 / 8007——**漏 8002 画廊、8010 hands、9455 petweb**
- **desktop**: 内嵌 hub 8009（`app.py:569`）、fish 8788（`:894`）、参考 hands 8010（`reference_hands.py`）、探测 9440/8770 开发端口（`services.py:14-15,20`）

## 五、汇总表 1：服务 × 页面 × 接口总表

| 端口 | 服务 | 入口 | 页面 | 主要接口 | 启动注册 |
|---|---|---|---|---|---|
| 8001 | 网页聊天 | code/webchat/standalone_server.py:32 | /、/doodle | POST /api/send、GET /api/health、/api/push(空)、/api/doodles(空) | configure:39；open_entry 换成 fish 版 |
| 8002 | 画廊 | code/art/gallery_server.py:18 | /、/doodle | GET /api/doodles、/art/<file> | configure:39；open_entry:30；**launch_with_check 漏** |
| 8003+8004 | 视频通话 | code/video/server.py:119,116 | /、/playalong、/her-notes、/static/live2d/widget2\|preview\|expr-preview、cert-help | 全表见 §4 | configure:39-40；open_entry:33 |
| 8005 | 生命面板 | code/lifeviz/server.py | /（index.html+13 JS） | GET /api/state | 三处注册 |
| 8006 | 记忆星图 | code/brainviz/server.py:35 | / | /api/graph、stats、decay、recent、search、node、avatar.png(404) | 三处注册 |
| 8007 | 大平层 | code/houseviz/server.py:54 | /与/3d→three.html、/2d→index.html | GET /api/house、plan.json、art/*、bg/*；POST action、tvframe、move | configure:40；open_entry:181 |
| 8009 | Hub | code/hub/server.py:30 | /、/she、/brain/、/lvb/、/runtime | /api/status、ping、art、camera_source、ops、she、life、brain-*、runtime/{action} | 三处注册；desktop 内嵌 |
| 8010 | 她的手 | code/lab/hands/hands_server.py:53 / services/hands/server.py:28 | / | GET health/hand/actions/windows/running/volume；POST hand/stop/resume/do（参考版 /do=501） | open_entry:34（占位版） |
| 8014 | 面板 MJPEG | code/video/panel_stream.py:30 | /panel.mjpg | GET 流 | **无启动方** |
| 8017 | 陪玩策略（期望） | 仓内无 server | — | /focus、/play_rule、/mode（hands_client.py:155-172 调用） | **无服务、无注册** |
| 8090 | 配置向导 | setup/server.py:26 | / | 配置读写 | open_entry:156,190 |
| 8898 | 运行时控制（期望） | 仓内无 server | — | /health、/{action}（hub/server.py:32-33,:349-360） | **无服务** |
| 9455 | 桌宠 PetWeb | code/app/petweb/host_server.py:25 | /→obs-pet.html、/figure-frame、web/{pet,dress,overlay,figure-frame}.html | /api/figures(+status)、/api/skin、/api/prefs、/api/looks、/socket WS、import/remove(恒400) | **未注册任何启动链** |
| 8788 | fish_runtime（desktop 内嵌） | desktop/app.py:894 | fish_runtime 提供 | /api/health、/api/push | desktop 启动 |
| — | Desktop UI | desktop/app.py | 单 SPA 11 screen | 31 条 API | desktop/install.ps1 |
| — | services/ 骨架栈 7 件 | services/*/server.py | 各自 index.html | 各自 /api/* 最小实现 | 仅 hands 进启动链 |

## 六、汇总表 2：依赖外部缺失组件/硬件清单

| 依赖 | 证明行 | 影响 |
|---|---|---|
| Live2D 模型文件（companion/companion_full） | code/video/static/live2d/live2d.js:308、live2d2.js:44；code/lifeviz/static/live2d-dashboard.js:41；code/houseviz/static/three-app.js:1972 | 仓库仅 JS 库，model3.json/贴图不在仓 |
| ComfyUI（E:\ComfyUI视频制作\ComfyUI + E:\Comfy-Desktop 共享目录） | code/art/make_art.py:29,31,38-39；sketch2art.py:26,31,125-136 | 画廊页可用，但 AI 生成/线稿转绘全依赖本机 ComfyUI+SDXL checkpoint |
| whale 桌宠素材包 | code/app/petweb/host_server.py:4-7；web/pet.js:59 fetch /web/whale/model.json | petweb whale 形象 404，仅内置 coo 程序化形象可用 |
| petweb 缺失路由 | web/speech.js:73 POST /api/speech、web/dress.js:551 /api/figures/import/cancel（host_server.py:237-252 未提供） | 桌宠发音静默失败、导入取消失效 |
| petweb 桌面 WS 桥 8770 | code/app/petweb/web/pet.js:285 | 仓内无 8770 服务 |
| 8017 陪玩策略服务 | code/lab/hands/hands_client.py:155-172 | 焦点/陪玩规则接口不可达 |
| 8898 运行时控制 | code/hub/server.py:32-33,349-360 | /runtime 页操作转发到不存在的仓内服务 |
| TLS 证书 data/tls/server.crt\|key | code/video/server.py:113-117；code/tools/make_tls_cert.py:4 | 8004 HTTPS 手机端需先跑 make_tls_cert 并装 CA |
| faiss 索引 livingmemory.index | code/video/server.py:105 | 记忆检索依赖索引文件存在 |
| Ollama 11434（qwen3-vl:4b + bge-m3） | code/lab/memory_brain/companion_brain.py:26 附近；code/hub/static/index.html:1202-1211 SVC 表 | 夜间记忆脑/链接嵌入依赖本地 Ollama |
| edge-tts / piper 模型 + ffmpeg | code/video/server.py:50-54；code/lab/tts/local_tts.py:14 | 语音合成链 |
| SenseVoice ONNX 模型 | code/lab/asr/asr_lib.py:12-15 | ASR |
| DeepSeek API key | code/webchat/standalone_server.py:50-53；desktop checker.py | 聊天 LLM |
| 9440 开发机 Hub 端口 | desktop/backend/services.py:14 | 开源包环境 9440 恒探测失败（容错） |
| 静态资源缺失 | code/brainviz/server.py:490 → static/ 无 avatar.png；code/houseviz/static/index.html:28；hub /permissions（index.html:1086,1952）server.py 无路由 → 404 | 若干图标/权限面板断链 |
| 摄像头/麦克风硬件 | video /api/presence:359、voice_enroll:560；lab/voice/wake_test | 物理设备 |

## 七、给覆盖矩阵的关键结论（DSH 插件遗漏面）

1. **未进任何自动启动链的端口**：9455（petweb 桌宠）、8014（面板流）、8017、8898、8090（仅首次配置）。
2. **启动链双口径**：`open_entry.py`（开源栈，7 服务，hands=占位版、chat=fish 版）vs `code/app/launch_with_check.py`（桌面栈，6 服务，漏 8002/8010/9455）vs `desktop/app.py`（内嵌 hub+fish+参考 hands）。
3. **插件可覆盖的核心页面**：hub /she、/brain、/lvb（12 JS 生理可视化）、houseviz three.html/2d、lifeviz 13 JS、brainviz、art gallery、video index/playalong/her-notes/widget2、petweb 5 页 + dress 工作台——大部分页面/接口在 dsh-plugin 中未见对应暴露（以插件仓库侧覆盖矩阵核对为准）。
4. **数据面**：全部状态落在 `data/`（mood_state.json、house-state.json、she_state.json、petweb.json、camera_source.json、ops_events.jsonl、mood_events.jsonl、livingmemory.db、chat.db、auth.db、memory_links.db、pending_memories.json），插件只需挂这些文件+HTTP 代理即可补齐。
