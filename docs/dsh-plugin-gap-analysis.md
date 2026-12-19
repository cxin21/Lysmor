# Lysmor 插件 × DSH 六页签接入 —— 全量盘点与缺口分析（T1）
> **文档状态：historical（历史证据，非当前规范）** · 当前有效设计见 [DESIGN-INDEX.md](DESIGN-INDEX.md)

> 编写：auditor（团队 lysmor-dsh-plugin-completion，任务 t1，attempt 0f1f9410-ef57-4aee-8e3c-8fc229b87ae8）
> 证据时间：2026-12-14T15:11–15:16（本机实测）
> 仓库：`D:/DSH-PLUGIN/Lysmor`，HEAD `28c73ec`
> 插件快照（2026-12-14T15:09:15 sha256）：`index.js`=e730a7bb6539b5cdf0d567619cad81212c25b496f5f0f5c42c9121a3f9b8f5ac、`client.js`=fede3f2e…、`bridge.js`=66c0b5f6…、`config.js`=36199709…、`credentials.js`=cd7a3ef2…、`persona.js`=6328fca7…、`snapshot.js`=5a2aa710…。`src/` 与 `lib/` 同名文件内容一致（lib 为构建产物）。

---

## 0. 先说结论（三句话）

1. **插件代码面已经相当完整**：7 条 webServer 路由 + 3 条宿主 fetch 路由 + 5 个工具 + 2 个命令 + 侧栏六页签，全部 200 可用（实测宿主 `50060`）。
2. **六页签里只有「配置」「概览」是真数据可用**；**生命 / 记忆 / 大平层 / 画廊 四个页签在本机取到的都是空或仅统计量**，根因是插件读的路径与本机真实产物路径分裂（`data/*` vs `runtime/fish_runtime/*` vs `code/*`），且五个面板服务只剩 2 个活着。
3. **用户当前看到的 GUI（`127.0.0.1:50054`，DSH 桌面宿主，PID 59304，启动于 2026-12-12 13:03:01）根本没有加载本插件**——插件 2026-12-14 12:03 才首次提交，该进程早于插件存在；插件只在今日 14:57 启动的 `dsh web --port 50060`（PID 63732）里生效。**这是「在 dsh web 实测通过」这条验收的最大环境陷阱**。

---

## 1. 实测环境（进程 / 端口）

| 端口 | 进程 | 启动时间 | 插件路由 | 结论 |
|---|---|---|---|---|
| 50054 | `DeepSeek Harness.exe` desktop-host，profile `desktop`，PID 59304 | **2026-12-12 13:03:01** | `/__lysmor-companion/{panel,config,workbench,rational,asset}` **全部 404（0 字节）** | 用户当前 GUI，**无插件** |
| 50060 | `dsh web --port 50060 --no-open`，PID 63732 | **2026-12-14 14:57:01** | 全部 **200** | 唯一可作验收靶机的实例 |
| 8791 | 鱼脑 `standalone_webchat`（PID 64440） | — | — | 六端点 200 |
| 8005 | lifeviz | — | — | 页面 200，`/api/state` 200 |
| 8002 | gallery_server（PID 25808） | — | — | 页面 200 |
| 8006 | brainviz | — | — | **未监听** |
| 8007 | houseviz | — | — | **未监听** |
| 8009 | hub | — | — | **未监听** |
| 8898 | supervisor | — | — | **未监听** |

对照实验（排除「路径写错」）：在 50054 上另一款插件 `dsh-prompt` 的 `/_dsh/dsh-prompt` 同样 404（返回结构化 JSON `{"ok":false,"error":{"code":"not_found",...}}`），而 lysmor 的 404 是 0 字节——说明 50054 的请求根本没进插件路由表，属「进程未加载该插件」，不是命名空间问题。

---

## 2. 六页签逐页签盘点

页签定义：`dsh-plugin/lysmor-companion/src/client.js:519`（`tabs` 数组）、`:548` 渲染 nav；数据统一来自 `GET /__lysmor-companion/workbench`（client.js:115 常量、:514 拉取、:521 每 8s 轮询）。

### 2.1 概览 Overview（client.js:283-390）
- **现有可交互功能**：无写操作，纯展示——三态灯（`bridge.triState`）、6 张指标卡（今日轮次 / 主动消息数 / 绑定+理智 / 房间数 / 画作数 / 记忆库体积）、「她此刻」数值条（最多 8 条）、她的主动消息列表（最多 20 条）、`pollError` 卡。
- **真实数据源**：`/__lysmor-companion/panel`（index.js:370-423）汇总 `cache.health/cache.today/cache.push`，数据由 `bridge.js:82-121` 直连鱼脑。
- **实测**：`/workbench` 200，`today={"ok":true,"date":"2026-12-14","turns":15,"user_messages":9,"assistant_messages":6,"first_user":"在吗","last_assistant":"就一句话：你难受的时候，我一点想笑的心思都没有"}`；`bridge.triState="green"`；`push=[]`。→ **指标卡/今日轮次真实，主动消息恒空**。

### 2.2 生命 Life（client.js:391-427）
- **现有可交互功能**：只读——`life_state` 顶层 0~1 数值画条（≤18 条）、|v|>1.5 的「其他数值」表（≤30）、来源路径；无数据时 Empty。
- **插件读的路径**（index.js:475-484）：`data/state/life_state.json` → `data/state/mood_state.json` → `<fishRoot>/lifekernel/state/life_state.json`，**取第一个存在的即 break（三者不合并）**。
- **实测**：`life={"exists":false,"path":"D:\\DSH-PLUGIN\\Lysmor\\runtime\\fish_runtime\\lifekernel\\state\\life_state.json","data":null}`；`data/state/` 目录下只有 `gate_token.txt`。→ **页签空白**。
- **但数据是有的**：`GET http://127.0.0.1:8005/api/state` → 200，2718B：`{"hunger":0.35,"hunger_text":"不饿","dopamine":0.5,"oxytocin":0.45,"cortisol":0.2,"serotonin":0.65,"noradrenaline":0.5,"energy":0.496,"axes":{"sympathetic":0.29,"parasympathetic":0.643,"stress_load":0.12,...}}`（lifeviz 侧 `code/lifeviz/server.py:469` 处理该路由，`:71-75` 对缺失字段给 0.5 默认值）。**插件没有接这条路由**。

### 2.3 记忆 Memory（client.js:429-467）
- **现有可交互功能**：只读三卡（`livingmemory.db` 体积/更新时间、`standalone_chat.db` 体积/更新时间、今日轮次）+ 今日首末句摘要表。**无条目列表、无检索、无星图**。
- **插件读的路径**（index.js:486-492）：`data/livingmemory/livingmemory.db` 或 `<fishRoot>/livingmemory/livingmemory.db`；`chatDb=<fishRoot>/lifekernel/state/standalone_chat.db`。
- **实测**：`memory.db={"exists":false,"path":"D:\\DSH-PLUGIN\\Lysmor\\data\\livingmemory\\livingmemory.db"}`；`chatDb={"exists":true,"size":12288,"mtime":1797231745573}`。→ **只剩一个 12KB 的聊天库体积**。
- **但检索能力是有的**：`code/brainviz/server.py:469-481` 提供 `/api/graph、/api/stats、/api/decay、/api/recent、/api/search、/api/node`，库指向 `data/livingmemory/livingmemory.db`（`:32`）。服务 8006 未启动 + 插件零接入。

### 2.4 大平层 House（client.js:469-520）
- **现有可交互功能**：读 `plan.json` 画只读 SVG 平面图（房间 rect / labelPos / viewBox 320 等比）、房间数 / 区域数 / 家具数统计、`house-state.json` 有无与更新时间、房间 tag 列表、家具列表（≤20）、来源路径。
- **插件读的路径**（index.js:493-494）：`code/houseviz/plan.json`、`code/houseviz/house-state.json`。
- **实测**：`plan.exists=true`（3490B）但内容是**仓库自带示例布局**——文件里自带 `"_说明":"通用示例布局（新装机的用户自己配一套；结构需与 server.py 期望一致）。"`；`house.state={"exists":false,...,"error":"ENOENT: no such file or directory, open 'D:\\DSH-PLUGIN\\Lysmor\\code\\houseviz\\house-state.json'"}`。→ **画的是示例房，且无任何状态**。
- **状态写入方**：`code/houseviz/server.py:743` `atomic_json(STATE_PATH, self.snapshot(now))`——只有 8007 跑起来且有人在 3D 页面操做过才会生成；8007 当前未监听。

### 2.5 画廊 Gallery（client.js:521-536）
- **现有可交互功能**：`data/art/gallery` 图片网格（figure + img + figcaption，≤60 张，mtime 倒序，kind 前缀 `sketch_*/doodle_*`，图片 URL `/__lysmor-companion/asset?name=…`）。无大图、无详情、无分组、无删除。
- **实测**：`gallery={"dir":"D:\\DSH-PLUGIN\\Lysmor\\data\\art\\gallery","exists":false,"items":[]}` → **永远空**；`/asset` 无 name 时 404 `{"ok":false,"error":"not found"}`。
- **三处路径分裂（关键）**：鱼脑写 `<fishRoot>/art/gallery`（`standalone_webchat.py:58`），gallery_server 读 `data/art/gallery`（`code/art/gallery_server.py:17`），`code/art/make_art.py:24` 写 `code/art/gallery`。而 `runtime/fish_runtime/art/` 目录整个不存在。

### 2.6 配置 Config（client.js:556-720）
- **现有可交互功能**：`GET /__lysmor-companion/config` 取 `config + meta.sections + hostModels`；动态渲染 provider/model（select 联动清空 model.model）/number/boolean/text/password 字段；保存 `POST {config, applyFish}`；「恢复鱼脑原配置」`POST /config/restore-fish`；「重新读取」；鱼脑 `llm_config.json` 信息块；状态文案。
- **实测**：`GET /config` 200（5386B，含 hostModels）；`POST /llm/v1/chat/completions`（`{"model":"scm-flash","messages":[{"role":"user","content":"说三个字"}],"max_tokens":16,"stream":false}`）→ **200 真补全**：`{"id":"chatcmpl-lysmor",...,"choices":[{"index":0,"message":{"role":"assistant","content":"三个字"},"finish_reason":"stop"}]}`。
- **配置落盘**：`~/.dsh/lysmor-companion/config.json`（575B）存在，`model.provider="scm"`、`model.model="scm-flash"`、`bridge.autoApply=false`、`panels={life:8005,brain:8006,house:8007,gallery:8002,hub:8009}`、`proactive.pollMs=6000`。
- **鱼脑侧**：`runtime/fish_runtime/llm_config.json` 已被插件接管——`provider_sources[0].api_base="http://127.0.0.1:50060/__lysmor-companion/llm/v1"`，`_lysmor_managed.at=2026-12-14T07:00:00.275Z`，备份 `llm_config.json.lysmor-bak`（249B，UTF-8 BOM）存在。
- **注意**：api_base 里钉的是 **50060**——一旦用别的端口起 dsh web，鱼脑会打到不存在的地址。

---

## 3. 现有插件实现清点（src/*.js）

### 3.1 宿主面 `src/index.js`（714 行 / 37328B）
| 能力 | 位置 | 实测 |
|---|---|---|
| 插件名/依赖注入 | :26 `name`、:28 `inject=['tools','connection','systemPrompt','commands','llm']` | — |
| 会话态 `~/.dsh/lysmor-companion/session-state.json` | :33-34、:44-59 读-合并-原子替换 | 文件存在 513B，含 6 个 session 的 `bound/rational` |
| 系统提示注入（scoped section，未绑定会话零注入） | :124-139（order 120） | 代码级 |
| 命令 `/lysmor`（绑定）、`/rational`（理智） | :141-155、:157-171 | 代码级 |
| 五个工具 | `lysmor_send`:182、`lysmor_health`:211、`lysmor_push`:223、`lysmor_doodles`:239、`lysmor_rational_mode`:249 | 代码级（toolOutput 契约 :176-179） |
| 宿主 fetch 路由 | `/api/lysmor/health`、`/api/lysmor/today-summary`、`/api/lysmor/send`（NDJSON 流）:277-314 | 代码级 |
| webServer 路由 | `/__lysmor-companion/rational`:338、`/panel`:370、`/config`:425、`/config/restore-fish`:451、`/workbench`:531、`/asset`:540、`/llm/v1/chat/completions`:560 | **50060 全部 200**；50054 全部 404 |
| 工作台聚合 | `buildWorkbench()`:469-529 | 见 §2 各页签数据 |
| 面板探活 | `PANEL_LABELS`:639-644（life/brain/house/gallery/hub）、`panelDefs()`:645-648、`probePanels()`:650（800ms 超时） | 实测 `panels=[{life,up:true},{brain,up:false},{house,up:false},{gallery,up:true},{hub,up:false}]` |
| 通知轮询 | `setInterval` :674，固定 6000ms；push 游标 at-least-once；cache.push 保留 20 条 | 代码级（不读 `cfg.proactive.pollMs`） |

### 3.2 客户端面 `src/client.js`（747 行 / 47581B）
- 模块注册 `window.__ModuleLoader__.load({id:'dsh-lysmor-companion/client'})`（:11-13，`jsx=react.createElement`）。
- 输入框坞按钮：`conversation.input.left` id=`lysmor-rational` order=10（:99-110），读 `/rational?session=`，2s 轮询 + 乐观更新（:52-95）。
- 侧栏页签：`sidebar.panellist` id=`lysmor` order=45 label=`Lysmor`（:725-733）+ `main` 槽 key=`lysmor` → `LysmorPanelPage`（:734-738），`apply()` 同时装坞与页（:741-747）。
- 六页签：`tabs`（:519）overview/life/memory/house/gallery/config；**全部只读**（无 POST、无发送输入框）。

### 3.3 桥面 `src/bridge.js`（8745B）与配置面 `src/config.js`（10581B）
- 发现/连接：`/api/health`（:52 探测）、候选端口 `8001/8788/8791/8899` + supervisor `8898/services`（:35-47）。
- 端点：health+proactive（:82-96 三态灯算法）、push since（:99-105）、doodles（:107-113）、today-summary（:114-119）、send NDJSON 三段超时（:121-160）。
- 配置：`CONFIG_PATH=~/.dsh/lysmor-companion/config.json`（:14）、`DEFAULTS`（:16-33）、`writeFishLlmConfig`（:79，首次写前留 `.lysmor-bak`）、`restoreFishLlmConfig`（:116）、`configMeta()` 分节（:130-185）。

---

## 4. 鱼脑对外 API 全集 vs 插件已接

| 鱼脑端点 | 定义位置 | 实测（8791） | 插件接入 |
|---|---|---|---|
| `/api/health` | standalone_webchat.py:940 | 200 `{"ok":true,"mode":"standalone","port":8791}` | ✅ bridge.js:52/83 |
| `/api/proactive-status` | :993 | 200 `{"live":true,"threshold_secs":90,"proactive_disabled":false,...}` | ✅ :89 |
| `/api/push?since=` | :963 | 200 `{"items":[],"last":0}` | ✅ :100 |
| `/api/doodles` | :988 | 200 `[]` | ✅ :107 |
| `/api/today-summary` | :995 | 200（turns 15，见 §2.1） | ✅ :114 |
| `POST /api/send` | :1011 起 | 空 body → 400 `{"ok":false,"error":"empty text"}` | ✅ 工具 `lysmor_send` + `/api/lysmor/send` |
| `/api/system-alert` | :945 | 200 `{"active":false,"at":0,"status":"ok","text":""}` | ❌ 未接 |
| `/api/screen` | :990 | 200 `{"ok":false,"text":""}` | ❌ 未接 |
| `POST /api/draw` | :1016 | **500** `art no output: python.exe: can't open file 'D:\\DSH-PLUGIN\\Lysmor\\runtime\\fish_runtime\\art\\make_art.py': [Errno 2] No such file or directory` | ❌ 未接（且本机已坏） |
| `/art/<name>` | :905-906 | 未测（无产物） | ❌ 未代理 |
| `/p/<path>` 反代 | do_GET | 未测 | ❌ 未用 |

---

## 5. 缺口清单（G-01 … G-26）

> 分级：**P0** = 阻塞「真数据可用」验收；**P1** = 功能可用性/交互缺失；**P2** = 一致性、可维护性、误导性。

### P0 · 环境与接入

**G-01｜用户当前 GUI（50054）未加载插件，六页签整体不可见**
- 缺什么：插件代码从未进入 50054 进程。
- 影响页签：全部六个。
- 证据：50054 监听 PID 59304，`CreationDate=2026/12/12 13:03:01`，命令行为 desktop-host + `profiles/desktop`；插件首次提交 `0e62de5 2026-12-14 12:03:32`，`~/.dsh/profiles/desktop/package.json` mtime `2026-12-14 09:12:05`（链接项在插件存在后才写入）。实测 `curl 50054/__lysmor-companion/{panel,config,workbench,rational,asset}` → 全部 `404 0B`；同机 `curl 50060/...` → 全部 200。

**G-02｜五个面板「只探端口、不嵌入」，富交互全部缺失**
- 缺什么：生命曲线、记忆星图、3D 大平层、画廊大图这些**本来就是 HTML 页面**的能力，插件只做端口探活 + 文本统计，没有任何 iframe / 内嵌 / 自绘曲线。
- 影响页签：生命、记忆、大平层、画廊（概览的 panels 卡也只剩 up/down）。
- 证据：index.js:639-658（`PANEL_LABELS`+`probePanels` 仅 `fetch(base+'/')` 判 up）；client.js 四个 Pane 只读 workbench JSON，无 iframe 元素。

**G-03｜3/5 面板服务未启动（8006 / 8007 / 8009）**
- 缺什么：brainviz(8006)、houseviz(8007)、hub(8009) 三个服务进程都没起；其中 hub 是有实现的（见 G-22 更正），属「未启动」而非「未实现」。
- 影响页签：记忆、大平层、概览（panels 卡三项红）。
- 证据：`panels` 实测 `[{"id":"life","up":true},{"id":"brain","up":false,"error":"fetch failed"},{"id":"house","up":false},{"id":"gallery","up":true},{"id":"hub","up":false}]`；`netstat -ano | grep LISTENING` 无 8006/8007/8009。

### P0 · 数据源（页签有壳无数据）

**G-04｜生命页签数据源缺失且选错：读文件（不存在）而不是读 lifeviz `/api/state`（有真实值）**
- 缺什么：`life_state.json` 三条候选路径全不存在，插件不调 8005 `/api/state`。
- 影响页签：生命。
- 证据：workbench `life.exists=false`；`curl 8005/api/state` 200 返回 hunger/dopamine/oxytocin/cortisol/serotonin/energy + axes（见 §2.2）。

**G-05｜`mood_state.json` 全仓缺失，插件完全不读情绪维度**
- 缺什么：情绪状态（lifeviz/houseviz/hub/video 都读 `data/state/mood_state.json`），插件既不在 lifeCands 里显式处理，也不读任何情绪端点。
- 影响页签：生命（情绪条）、大平层（氛围）。
- 证据：index.js:475-479 的 lifeCands 虽列了 mood_state.json，但「取第一个存在即 break」导致二者互斥且都不存在；`ls data/state/` 只有 `gate_token.txt`；写入方见 `code/lifeviz/server.py:18`、`code/houseviz/server.py:45`、`code/hub/server.py:37`、`code/video/server.py:2389`。

**G-06｜生命数值渲染规则会丢字段，且无历史趋势**
- 缺什么：只渲染 `|v|<=1.5` 的顶层数值（≤18 条）+ `|v|>1.5` 表（≤30），嵌套对象（`axes.*`）与字符串（`hunger_text`）不进主视图；无曲线/时间序列。
- 影响页签：生命。
- 证据：client.js:391-427 过滤逻辑；8005 `/api/state` 真实结构含 `axes` 嵌套与 `hunger_text` 字符串。

**G-07｜记忆页签无记忆：`livingmemory.db` 缺失，页面只剩一个 12KB 聊天库体积**
- 缺什么：无条目、无检索、无聚类、无衰减。
- 影响页签：记忆。
- 证据：workbench `memory.db.exists=false`、`chatDb.size=12288`；两候选路径 `data/livingmemory/`、`<fishRoot>/livingmemory/` 均不存在。

**G-08｜brainviz 的六个记忆 API 零接入（且服务未起）**
- 缺什么：`/api/graph、/api/stats、/api/decay、/api/recent、/api/search、/api/node` 全部未接。
- 影响页签：记忆（星图/检索/衰减）。
- 证据：`code/brainviz/server.py:469-481` 路由定义、`:32` DB 路径、`:35` PORT 8006；8006 未监听。

**G-09｜大平层画的是仓库示例布局，且无任何状态**
- 缺什么：`plan.json` 是自带「通用示例布局」的样板；`house-state.json` 不存在 → 无家具状态、无角色位置、无 3D。
- 影响页签：大平层。
- 证据：workbench `house.plan.data._说明` 原文；`house.state.error=ENOENT`；写入方 `code/houseviz/server.py:743`，8007 未监听。

**G-10｜画廊三处路径分裂，页签永远空**
- 缺什么：统一画廊根目录；插件只读 `data/art/gallery`。
- 影响页签：画廊（以及概览「画作数」）。
- 证据：鱼脑写 `<fishRoot>/art/gallery`（`standalone_webchat.py:58`）、gallery_server 读 `data/art/gallery`（`gallery_server.py:17`）、`make_art.py:24` 写 `code/art/gallery`；`runtime/fish_runtime/art/` 目录不存在；workbench `gallery.exists=false, items=[]`。

**G-11｜画廊无大图/详情/分组，`/art/<name>` 未代理**
- 缺什么：点击放大、元信息（生成时间/提示词）、sketch 与 doodle 分组、删除；`/asset` 只从 `data/art/gallery` 出图。
- 影响页签：画廊。
- 证据：client.js:521-536 只有 `figure>img+figcaption`；index.js:540-557 `/asset` 目录写死 `data/art/gallery`；鱼脑 `/art/` 见 `standalone_webchat.py:905`。

**G-12｜主动消息恒空，且没有 DSH 通知落地**
- 缺什么：`/api/push` 目前空 + `cfg.proactive.notify=true` 未被任何代码消费，通知不弹。
- 影响页签：概览（她的主动消息）。
- 证据：workbench `push=[]`；config.json `proactive.notify=true`；index.js:674 只入 cache，无 notify 调用。

**G-13｜system-alert / screen 未接**
- 缺什么：鱼脑有 `/api/system-alert`（含 `ERROR_REPORT.txt` 与 `life_health.json` 复合信息）与 `/api/screen`，插件未消费。
- 影响页签：概览（健康告警）、生命（她看到的屏幕）。
- 证据：8791 两路由 200（见 §4）；插件工作台/桥无对应字段（grep 无 system-alert / screen）。

### P1 · 交互

**G-14｜六页签全只读：页签内不能发消息、不能对话**
- 缺什么：发送输入框/按钮；只能靠 agent 工具 `lysmor_send` 或宿主 `/api/lysmor/send`。
- 影响页签：概览、记忆（写记忆纠正）等。
- 证据：`client.js` 全部 3 处 POST 都不在页签内——:73 是输入框坞的 `/rational` 开关、:602 是 config 保存、:618 是 config 恢复；client.js:519 `tabs` 各 Pane 均为只读展示组件，无输入框、无发送按钮。

**G-15｜出画（`/api/draw`）未暴露，且本机实测已坏**
- 缺什么：插件无触发出画入口；本机缺 `runtime/fish_runtime/art/make_art.py`。
- 影响页签：画廊（"让她画一张"）、概览。
- 证据：`POST 8791/api/draw` → 500 `art no output: python.exe: can't open file 'D:\\DSH-PLUGIN\\Lysmor\\runtime\\fish_runtime\\art\\make_art.py': [Errno 2] No such file or directory`；工具面只有只读 `lysmor_doodles`（index.js:239）。

**G-16｜绑定/理智模式在侧栏页不可见不可改**
- 缺什么：只有输入框坞按钮（client.js:52-110），六页签里没有开关。
- 影响页签：概览（只显示「绑定+理智」一个指标）。
- 证据：client.js:283-390 仅读 `bound/rational` 布尔；写入只发生在 dock 按钮的 `POST /rational`。

**G-17｜记忆纠正 / 提醒等 `/api/send` 旁路能力未暴露**
- 缺什么：鱼脑 `/api/send` 支持 `_memfix`（记忆纠正）、`_add_reminder`（提醒）、看摄像头/看屏幕/尝味等旁路指令，插件工具面无入口。
- 影响页签：记忆、生命。
- 证据：`standalone_webchat.py:1011` 起 do_POST 分支；插件 index.js:182-210 `lysmor_send` 只透传文本。

**G-18｜轮询间隔写死，配置项形同虚设**
- 缺什么：`cfg.proactive.pollMs=6000` 未被读取（宿主固定 6000、客户端固定 8000）。
- 影响页签：全部（刷新节奏不可调，长挂时浪费）。
- 证据：index.js:674 字面量 6000；client.js:521 字面量 8000；config.js:32 定义 pollMs。

### P1 · 配置

**G-19｜`autoApply` 当前为 false，且 llm api_base 钉死当前宿主端口**
- 缺什么：保存即写鱼脑的默认关闭；`llm_config.json` 的 `api_base` 写死 `http://127.0.0.1:50060/__lysmor-companion/llm/v1`，换端口启动 dsh web 即断。
- 影响页签：配置（以及所有依赖鱼脑 LLM 的页签）。
- 证据：`~/.dsh/lysmor-companion/config.json` `"autoApply": false`；`runtime/fish_runtime/llm_config.json` `api_base` 原文。

**G-20｜配置页签无连通性自检/无模型能力提示**
- 缺什么：「测试连通」按钮、代理存活指示、`maxTokens` 与鱼脑 `FISH_LLM_MAX_TOKENS` 的一致性提示。
- 影响页签：配置。
- 证据：client.js:556-720 只有保存/恢复/重读三个动作；代理实测可用（§2.6）但 UI 无自检入口。

**G-21｜链路故障无降级/无重连入口**
- 缺什么：鱼脑挂掉时 today/push/bridge 全红，页签无「重连/重启鱼脑」按钮，也无失败历史。
- 影响页签：概览、配置。
- 证据：index.js:667-700 `pollError` 只存最后一条；client.js 只有 pollError 文本卡。

### P2 · 一致性与运维

**G-22｜hub 8009 有实现但未启动，插件只探端口不嵌入 → 页签永久红**
- 缺什么：`PANEL_LABELS` 含 `hub`（index.js:639-644）、config 默认 `panels.hub=8009`；hub 服务本体存在（`code/hub/server.py`，670 行，`PORT = 8009`，聚合 8001/8002/8003/8005/8006/8007 的 JSON 给前端），但进程没起、插件也没有任何嵌入。
- 影响页签：概览 panels 卡（永久红点，误导为「功能缺失」）。
- 证据：`code/hub/server.py:30` `PORT = 8009`、`:47-49` 面板清单、`:530-606` 对 8003/8005/8006 的代理；实测 8009 未监听。

**G-23｜两套并行实现（宿主 fetch 路由 vs webServer 路由）易漂移**
- 缺什么：`/api/lysmor/{health,today-summary,send}`（index.js:277-314）与 `/__lysmor-companion/*` 各写一遍取数逻辑。
- 影响页签：全部（行为不一致时难定位）。
- 证据：index.js:277-314 与 :338-632 分别实现；today-summary 在两处各自组装。

**G-24｜token/口令链路不完整**
- 缺什么：鱼脑局域网访问需 `?t=<gate_token>`（`code/tools/gate.py`），`cfg.bridge.token` 只在 bridge 直连用；插件 webServer 路由本身无鉴权，靠宿主绑定 127.0.0.1。
- 影响页签：全部（局域网/多机访问场景不可用）。
- 证据：config.js:27 `token` 字段；bridge.js `authHeaders`；`data/gate_token.txt`（24B）存在。

**G-25｜错误上报面只做了一半**
- 缺什么：鱼脑 `/api/system-alert` 里带 `ERROR_REPORT.txt` 与 `life_health.json`，插件既没接该路由，也没有把 `ERROR_REPORT_FILE`(`standalone_webchat.py:52`) 内容展示。
- 影响页签：概览（健康/告警）。
- 证据：同 G-13。

**G-26｜六页签渲染未做浏览器级验证**
- 缺什么：本轮只验证到 HTTP/JSON 层；客户端 bundle 在真实浏览器里的渲染、页签切换、样式未截图验收。
- 影响页签：全部（`六页签以右侧面板页签形式接入`的验收必须真机截图）。
- 证据：本轮无浏览器会话；client.js:725-738 的 panellist/main 槽注册为代码级证据。

---

## 6. 已验证「真实可用」的部分（不能一棍子打死）

| 能力 | 证据 |
|---|---|
| `/__lysmor-companion/panel` | 50060 → 200，1011B，`triState:"green"`、`today` 真值 |
| `/__lysmor-companion/config` | 50060 → 200，5386B，含 hostModels |
| `/__lysmor-companion/workbench` | 50060 → 200，4128B，roots/plan/chatDb 真值 |
| `/__lysmor-companion/rational` | 50060 → 200 |
| `/__lysmor-companion/llm/v1/chat/completions` | 50060 → 200 真补全（`scm-flash` 返回「三个字」） |
| 鱼脑六端点 | 8791 全部 200（health/proactive-status/push/doodles/today-summary，send 参数校验生效） |
| lifeviz / gallery 页面 | 8005 / 8002 页面 200，8005 `/api/state` 有真实生理数值 |
| 配置落盘 | `~/.dsh/lysmor-companion/config.json` 与 `session-state.json` 均为真实写入产物 |
| 鱼脑接管 | `llm_config.json` 已指向插件代理，备份 `.lysmor-bak` 完好 |

---

## 7. 给后续阶段的输入（优先级建议）

1. **先把靶机钉死**：验收一律在 `dsh web`（当前 `--port 50060`）上做，并在文档/脚本里记录端口；50054 是桌面宿主，重启前不含插件（G-01）。若要在 50054 验收，必须先重启桌面宿主（超出本任务授权范围，需 captain 决策）。
2. **P0 取数改造**（可在一个卡里做完）：生命改接 `8005 /api/state`（含 axes 展平）+ 读 `mood_state.json` 若存在；记忆接 brainviz 六 API 的 `/api/stats+/api/recent+/api/search`；大平层在 `house-state.json` 缺失时明确降级为「示例布局」标识；画廊统一根目录（建议 `LYSMOR_GALLERY` 环境变量优先，回落 `data/art/gallery`，并兼容鱼脑 `<fishRoot>/art/gallery`）。
3. **P0 面板嵌入**：生命/记忆/大平层/画廊四页签加 iframe（同源反代 `/__lysmor-companion/panel/<id>/*` → `127.0.0.1:<port>`），保留现有只读统计作为 iframe 失败时的降级。
4. **P1 交互补齐**：页签内发送（复用 `bridge.js:121` send 流）、绑定/理智开关、出画按钮（先修 `make_art.py` 缺失）、system-alert 展示。
5. **验收记录**：G-26 的浏览器截图 + 每页签「真数据」字段清单（本文件 §2 可作为对标基线）。

---

## 8. 复现命令（可直接贴终端）

```bash
# 1) 靶机确认：谁在跑插件
netstat -ano | grep LISTENING | grep -E ":50054|:50060"
powershell -NoProfile -Command "Get-CimInstance Win32_Process -Filter 'ProcessId=<PID>' | Select-Object ProcessId,CreationDate,CommandLine | Format-List"

# 2) 插件路由（50060 应全 200；50054 应全 404）
curl -s -o /dev/null -w "%{http_code}\n" http://127.0.0.1:50060/__lysmor-companion/{panel,config,workbench}
curl -s -o /dev/null -w "%{http_code}\n" http://127.0.0.1:50054/__lysmor-companion/{panel,config,workbench}

# 3) 六页签数据面
curl -s http://127.0.0.1:50060/__lysmor-companion/workbench   # life/memory/house/gallery/today
curl -s http://127.0.0.1:50060/__lysmor-companion/panel        # triState + panels 探活

# 4) 鱼脑
curl -s http://127.0.0.1:8791/api/{health,proactive-status,push,doodles,today-summary}

# 5) 面板服务
curl -s -o /dev/null -w "8005 %{http_code}\n" http://127.0.0.1:8005/api/state
curl -s -o /dev/null -w "8002 %{http_code}\n" http://127.0.0.1:8002/
```
