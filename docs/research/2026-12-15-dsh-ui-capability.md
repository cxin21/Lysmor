# DSH Web 插件 UI 注入能力调研（dsh-ui-capability，2026-12-15）
> **文档状态：research（调研，非当前规范/非必做需求）** · 主题归口见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)

> 来源：调研子代理实读宿主 checkout（D:\DSH\resources\app\dsh\node_modules\@deepseek-ai\*，只读）与插件源码（dsh-plugin/lysmor-companion）。宿主简写 `@…/pkg/src/file:行`，插件简写 `插件/src/…:行`。

## 1) 插件如何声明 UI：manifest/patch 字段 + slot 全景

**Manifest 只负责"进入 bundle"，UI 全靠 client 代码注册。**
- 包补丁：插件根 `cordis.patch.yml`（全文 3 行）`- insert:\n  - id: lysmor-companion\n    name: dsh-lysmor-companion`——仅把包插进插件组。patch 语义实现在 `@…/cordis-plugin-include/src/index.ts:10-14`。
- package.json 的 `"dsh"` 字段由 `@…/dsh-client-modules/src/index.ts:890-915`（`resolveMeta`）解析：要求 `platform === 'web'`（:905）、`exports["./client"]` 存在（:906-907），`inject`/`external`/`immediately` 进 meta（:909-915）。本插件值 `{bundle:{patch:'./cordis.patch.yml'}, client:{inject:[],platform:'web'}}`。
- **UI 声明是代码不是配置**：`插件/src/client.js:101-110`（`ctx.slots.inject('conversation.input.left', …)`）、`:1036-1065`（`ctx.inject(['slots','sidebarRightTabs'])` 后逐页签注册）。

**Slot 机制与种类**（`@…/dsh-cordis-client-runner/src/client/slot-catalog.ts`，5870 行生成文件，共 116 个槽）：
- kind 5 种（:33 注释）：`single`（独占替换）/ `list`（并列追加）/ `keyed`（按 key 分发）/ `chain`（自带选举）/ `hoc`（包裹 owner）。scope：`root`/`session`/`session-maybe`。
- 关键槽：
  - `root` :3284 —— 渲染树根，被 ui-layout AppFrame 占用，doc 明写 "**DO NOT register here**…For a surface of your own that floats over the whole app, register into `shell.overlay` instead"。
  - `shell.overlay` :4009 —— **list/root 全框浮层**，"click-through — entries opt back into pointer events"，20 个 shipped 占位者（toast/对话框等），`replaceRisk:'none'`。
  - `main` :2667 —— keyed/root 中央面板（conversation、PluginManagerPage、TaskManagerPage）；`main.conversation` :2708。
  - `sidebar.panellist` :4320 —— list/root 全局面板图标（与 main 成对）；`.actions` :4374。
  - `sidebar.right.pane.tab` :4429 —— keyed/session 右栏页签体（本插件 19 页签用此）；`.title` :4489；`rightbar` :3204 / `rightbar.session` :3238。
  - `conversation.input.left` :1479、`conversation.input.dock` :1410（doc 明写 "fixed overlays must portal to the document body"——宿主官方认可 portal 到 body）、`conversation.composer` :830/`.bar` :887、`conversation.chat.*` 全家、`conversation.header*` :992-2368、`contextMenu.*` :87/131、`tool.view.cordis` :5731、`tool.call.toolview` :5611、`plugins.*` :2747-3147、`settings.*` :3318-3945、`sidebar.session.*`/`deliverables.*`/`workspace.toast` :5818 等。
- **能放什么**：一律 React 组件（`React.createElement`，禁 import，CLIENT_NOTES ④ slot-catalog.ts:72-79）。整页 = `main` keyed 面板或 `sidebar.right.pane.tab`；**iframe 可作为组件内容放进任何槽**（13 个 iframe 页签即证）。注册铁律：必须 `inject:['slots']` 且包在 `ctx.slots.inject(key,…)` 内，注册进未声明槽直接 throw（slot-catalog.ts:72-79）；插件侧 `guard.ts:93-137` 的 Proxy 强制 name、自动分配 shadowing 优先级（chain 除外）、`tool.view.cordis` 只收 `key:'self'` 并绑定为 `pluginId.packageId`。

## 2) `/__lysmor-companion/*` 的放行/代理链

不是代理，是**同一 webServer 上的命名路由，先于 SPA fallback 命中**：
- 服务本体：`@…/dsh-host-webserver/src/index.ts` —— `Context.webServer` :41-43；`WebRoute{kind:'exact'|'prefix',path,handler(req,res)}` :56-63；`register()` :445-452（重复 (kind,path) 才 throw，**无白名单、无鉴权检查**）；匹配顺序 exact → 最长 prefix → fallback（:500-504,:648-651）；`registerFallback` :477-483（唯一 fallback=SPA dist）。
- 插件注册侧：`插件/src/index.js:316-383`（exact `/__lysmor-companion/rational`）、`:349-383` `/panel`、`:405-445` `/config`、`:648-668` `/workbench`、`:662-679` `/asset`、`:683-757` `/llm/v1/chat/completions`。handler 是 Node 风格 `(req,res)` 自写 `writeHead/end`（样板注释 :293-297）。
- 其它路由组成：`@…/dsh-client-connection/src/index.ts:141-162` 注册 prefix `/api`（`connection.admit` 未过→401/403）+ exact `/connect`；`@…/dsh-client-connection/src/rpc-host.ts:213-220` —— `/api` 下 exact fetch 路由要求 `peer.principal.kind==='owner'` 否则 403（所以插件把敏感 API 走 `ctx.connection.fetch.register`，插件/src/index.js:254-291 注释 "BR-129: no bare webserver routes"）；`@…/dsh-client-modules/src/index.ts:234,:705-708` 注册 prefix `/plugins` 供插件 client bundle；fallback 归 `@…/dsh-host-frontend-static/src/index.ts:152-165`。
- **CSP：整张 web 页面没有任何 CSP**。全 checkout grep `content-security-policy` 仅 3 处且都与 web shell 无关：`dsh-client-modules/src/index.ts:1255`（用户上传 SVG 媒体加 `script-src 'none'`）、`dsh-deepseek-account/src/index.ts:806`（自家登录页）、documentpreview 预览文档头。静态响应头只有 content-type/cache-control/etag（dsh-host-frontend-static :110/:116）。同源 fetch `/__lysmor-companion/*` 天然放行——`插件/src/client.js:19` 注释即此机制。**注意**：裸 webServer 路由不过 cookie 鉴权（与 `/api` 不同），敏感 API 必须分流到 connection。

## 3) 任意区域注入 DOM / 事件边界 / 样式隔离

- **契约层面：只能经声明 slot**（slot-catalog.ts:72-79 CLIENT_NOTES ①）。插件端注册守卫 `@…/dsh-cordis-client-runner/src/client/guard.ts:93-137` + 崩溃归因 `runtime.ts:181-215`。
- **技术层面：没有沙箱**。无 shadow DOM（runner 全包 grep 无 shadow root）；插件 client 同页同 realm（client.js:7 经 `window.__ModuleLoader__.load` 进页；:11 `require('react')`；:27-34 `installCss()` 直接 `document.createElement('style')` 后 `document.head.appendChild`——已证明可操作 slot 之外的 DOM）。悬浮 widget 技术可行，**支持路径**是 `shell.overlay`，宿主对 dock 槽 doc 官方承认 "fixed overlays must portal to the document body"（slot-catalog.ts:1410/1479）。
- 事件边界：无（同一 React 树、同一 document）；样式隔离：无强制，靠约定——`dataset.pluginCss` 标记 + `lysmor-*` 类前缀 + 主题变量 `var(--dsw-alias-*)`（client.js:27-34、:127）。

## 4) iframe 是否被允许

**允许，无宿主侧限制**：web 页面无 CSP → 无 `frame-src`；webserver 不发 `X-Frame-Options`（全局 grep 仅 deepseek-account 自家页面 :806）。运行证据：`插件/src/client.js:255-275`（embed 表）+ `LysmorEmbedPane` :782-799（`iframe {allow:'camera; microphone; autoplay; clipboard-read; clipboard-write; fullscreen', referrerPolicy:'no-referrer'}`，未加 sandbox）。宿主自家对不可信预览文档才加 sandbox（documentpreview `HtmlBody.tsx:68` `sandbox="allow-scripts"`、`:102` `srcDoc`+`sandbox=""`）。

## 5) 浏览器能力：getUserMedia / Notification / Audio

- **getUserMedia（麦克风/摄像头）：可用**。checkout 中唯一调用是 shipped 语音输入：`@…/dsh-experimental-client-ui-voice-input/src/client/audio.ts:63` `devices.getUserMedia({audio:{echoCancellation:true, noiseSuppression:true,…}})`、:75 `new AudioContext()`、:95 `new MediaRecorder(stream)`、:152 `OfflineAudioContext`。无 `Permissions-Policy`/`Feature-Policy` 响应头（全局 grep 零命中）、无 `setPermissionRequestHandler` ——按浏览器默认权限流程；`http://127.0.0.1` 属 potentially-trustworthy origin，授权弹窗即可。
- **Notification：零使用、零限制**（grep 无命中）→ 浏览器默认可用。
- **Audio 播放/录制：无 DSH 侧限制**。无 CSP `media-src`；shipped 功能已用 AudioContext/MediaRecorder；插件 iframe `allow` 已含 `autoplay`（client.js:796）。自动播放仅受浏览器策略（用户手势）约束。
- 桌面壳：`@…/dsh-desktop-host/package.json` 自述 "Private Node-mode host process for the Electron desktop application"（仅 lib/，BrowserWindow 相关源码不在 checkout 内）。

## 6) 自定义斜杠命令 + 其它区域按钮

- **斜杠命令：可以**。宿主命令服务 `@…/dsh-commands/src/types.ts:60-65`（`name` 无斜杠小写、`description`、可选 `input` hint）、事件 `command/run` :105、settled `{kind:'success'|'error', text}` :36-41/:107-114。插件已注册两条：`插件/src/index.js:117-131`（`lysmor`）、`:133-147`（`rational`）。
- **其它区域按钮：只能落在已声明槽**。已证可用位：`conversation.input.left`（本插件两按钮，client.js:101-110）、`conversation.input.dock`（:1410 横幅位）、`sidebar.panellist`（:4320 侧栏图标，与 `main` :2667 配成整页）、`tool.view.cordis`（:5731 工具卡内交互区）、各 `header.*`/`settings.*`/`deliverables.*`。不能发明槽名。

## 7) 结论：右下角悬浮桌宠 widget + 面板内语音输入

**桌宠 widget 机制路径（推荐 A）**：
- **A. `shell.overlay` 槽条目（最优）**。依据：slot-catalog.ts:4009-4078（list/root、全框浮层、"above every column and outside their scroll containers"、层 click-through、additive `replaceRisk:'none'`、20 个 shipped 先例）；渲染器 `@…/dsh-client-ui-layout/src/client/AppFrame.tsx:281`（`renderSlot('shell.overlay',{})`）、:328（`<div className={css.overlayLayer} data-shell-overlay>{overlays}</div>`）；CSS `AppFrame.module.css:365-372`：`.overlayLayer{position:absolute;inset:0;z-index:20;pointer-events:none}` + `.overlayLayer > *{pointer-events:auto}`。实现：`ctx.slots.inject('shell.overlay', ()=>slots.register({name:'shell.overlay', id:'…pet', order:N}, PetWidget))`，根节点 `position:fixed` 右下、`pointer-events:none` 透明包裹层，内层桌宠盒 `pointer-events:auto`；透明/拖动/点击均为普通 DOM 能力（同 realm）。限制：无样式/事件隔离（前缀类 + `--dsw-alias-*`）；侧栏抽屉遮罩 `drawerMask` z-70（AppFrame.module.css:311-323）会临时盖住 z-20 浮层；不能 import、必须 createElement；root 槽不可用（:3284 doc）。
- **B. 右栏页签 iframe（现状已具备）**：`sidebarRightTabs.register` + `sidebar.right.pane.tab`（client.js:1036-1065，`:255-275` pet 9455 页签即此）——非悬浮形态。
- **C. 独立窗口**：插件在 webServer 注册 exact 路由 serve 独立 HTML，用户开新标签/窗；或复用 9455 pet.html（OBS 浏览器源已用）。DSH web 内没有"插件请求原生窗口"的宿主 API（checkout 未读到）。
- 另有 D：`sidebar.panellist` 图标 + `main` 整页面板（plugin-manager 先例）——整页形态，不悬浮。

**面板内 getUserMedia 语音输入：允许。** 依据链：无 Permissions-Policy/CSP → 浏览器默认权限；shipped 语音输入已同页同 realm 调 `getUserMedia`（audio.ts:63-95）；插件槽内组件同源同 realm 可照抄；或走 iframe 路线（`allow:'microphone'` client.js:796）。唯一门槛是浏览器对该 origin 的一次性授权弹窗。

**未读到项**：Electron 主进程（BrowserWindow/权限处理器）源码不在宿主 checkout（dsh-desktop-host 仅 lib/）；除上述 3 处无关 CSP 外未读到任何全局 CSP/权限头配置。
