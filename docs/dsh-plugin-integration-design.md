# Lysmor 插件接入 DSH · 阶段2 接入设计
> **文档状态：superseded（被取代，非当前规范）** · 当前有效设计见 [DESIGN-INDEX.md](DESIGN-INDEX.md)；当前 canonical 见 design-v3-research-driven-2026-12-17.md 与最新插件设计

| 字段 | 内容 |
| --- | --- |
| 任务 | t2 阶段2 接入设计（基于 T1 缺口清单 G-01…G-26） |
| 作者 | architect |
| 验收靶机 | http://127.0.0.1:50060（dsh web --port 50060，PID 63732，2026-12-14 14:57 启动） |
| 宿主版本 | @deepseek-ai/dsh-client-ui-sidebar-right v0.2.2-rc.5 |
| 证据口径 | 所有结论带 文件:行号 或 命令实测输出；无证据的判断标「待验证」 |
| 数据红线 | 禁止占位/假数据；无数据必须给诚实空态 + 数据来源路径 + 可操作下一步 |

> 本文只做设计，不改代码。阶段3 起按第 5 节顺序实施，每条缺口都以本文的【接入点/数据来源/空态/降级】为验收口径。

---

## 0. 环境基线（T1 已实测，本阶段复核）

| 项 | 实测值 | 证据 |
| --- | --- | --- |
| 验收宿主 | 50060 插件路由全 200（/panel 1011B、/config 5386B、/workbench 4128B、/rational、/llm/v1/chat/completions 真补全） | captain 实测 + T1 |
| 桌面宿主 50054 | 插件路由全 404/0B；进程启动于 2026-12-12 13:03:01，早于插件首次提交 12-14 12:03 | T1 实测 |
| 生命服务 8005 | GET /api/state → 200 / 2718B，字段含 hunger/hunger_text/dopamine/oxytocin/cortisol/serotonin/noradrenaline/energy/axes{...dominant} | code/lifeviz/server.py:469-478 |
| 记忆服务 8006 | 未监听（curl 失败）；实现完整：/api/graph、/api/stats、/api/decay、/api/recent、/api/search、/api/node | code/brainviz/server.py:463-481 |
| 大平层 8007 | 未监听；实现完整（3D/2D/api/house/plan.json） | code/houseviz/server.py:933-968 |
| 画廊 8002 | GET / → 200 / 3644B；/api/doodles、/art/<name> 可用 | code/art/gallery_server.py:111-134 |
| hub 8009 | 未监听；实现 670 行 | code/hub/server.py:30 |
| 鱼脑 8791 | 六端点在线；/api/push 实测 items=[] | bridge.js:100-127 |
| 本机数据文件 | data/ 只有 gate_token.txt(24B)；data/state、data/art、data/livingmemory 全不存在；runtime/fish_runtime/art/ 不存在 | ls 实测 |

**结论**：能出真数据的只有「配置」「概览」；「生命」有服务的真数据但插件没接；「记忆/大平层/画廊」本机无数据文件、服务未启动 → 这三页的正确形态是「诚实空态 + 可操作启动指引」，不是塞假数据。

---

## 1. 右侧面板页签契约（生死题）

### 1.1 结论先行

**第三方插件可以注册自定义页签，并在会话右侧打开。** 三条独立证据：

1. **产品自己这么说**：`dsh-client-ui-sidebar-right/README.md:80-86`「A tab type registers in two stages, and the shipped guide type goes through exactly the same public path a type from another package does (ui-sidebar-documentpreview is the live proof).」
2. **有活的第三方先例**：`@deepseek-ai/dsh-client-ui-sidebar-documentpreview/lib/client.js` 是一个独立发布的包，用 `ctx.effect(() => ctx.sidebarRightTabs.register(textDefinition()), ...)` + `ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({name:'sidebar.right.pane.tab', key: TEXTPREVIEW_ID, ...}, TextPreview))` 完成两阶段注册，并注册了同名 `.title` 槽。实测 grep 原文（`lib/client.js`）：`ctx.slots.inject('sidebar.right.pane.tab',()=>ctx.slots.register({name:'sidebar.right.pane.tab',key:TEXTPREVIEW_ID,locale:NS,store,children:{...}},TextPreview))` 与 `ctx.slots.inject('sidebar.right.pane.tab.title',()=>ctx.slots.register({name:'sidebar.right.pane.tab.title',key:TEXTPREVIEW_ID},TextTitle))` —— 槽 key 都等于 `TEXTPREVIEW_ID`，印证 1.2 的「key = definition.id」。
3. **服务是公开 provide 的**：`src/client/index.ts:182-183` `ctx.reflect.provide('sidebarRightTabs', tabs)` 与 `provide('sidebarRight', controller)` —— 任何插件都能 `ctx.inject(['sidebarRightTabs','sidebarRight','slots'], ...)` 拿到。

**左侧边栏的旧注册方式不可用于右侧**：现有实现 `dsh-plugin/lysmor-companion/src/client.js:726-735` 走的是 `sidebar.panellist`(id=lysmor, order=45) + `main` 槽 —— 那是左栏列表项 + 整页内容，右侧面板完全不认这两个槽。六页签要搬到右侧，必须改走 `sidebarRightTabs`。

### 1.2 两阶段模型

| 阶段 | 做什么 | API | 生命周期 |
| --- | --- | --- | --- |
| 阶段1 | 声明「类型」：我是谁、我叫什么 kind、我认哪些地址、我在引导页出现吗 | `ctx.sidebarRightTabs.register(definition)` | 静态、返回 disposer；内部已用 registry 自己的 `ctx.effect` 注册 |
| 阶段2 | 声明「页签体」：给我一个会话+一个 tab，我画什么 | `ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({name, key}, Body))` | 必须包在自己的 `ctx.effect` 里 |
| 阶段2b（可选） | 页签标题（chip 文本可动态刷新） | `sidebar.right.pane.tab.title` 槽，同名 key | 不注册则用开页时捕获的 `title(address)` 文本 |

两阶段都用 `definition.id` 作为槽的 `key`，不是 `kind`。
证据：`src/client/contract/slots.ts:52-58` 注释原文「A tab type registers here under its `definition`'s `id` and receives every tab of that kind, in every pane, docked or floating.」；`src/client/tab-registry.ts:96-104` 对 id 的说明「it is the key its body and title register under in the `sidebar.right.pane.tab` and `sidebar.right.pane.tab.title` seats」。

### 1.3 阶段1 参数逐字段（`src/client/tab-registry.ts:94-139`）

| 字段 | 类型 | 必填 | 语义 | 行号 |
| --- | --- | --- | --- | --- |
| `id` | string | 是 | 实现身份，全局唯一（重复注册抛 `tab type id "X" is already registered`）；也是 body/title 槽的 key | :94-104, :262 |
| `kind` | string | 是 | 类型判别符，`openTab(kind)` 用它。kind 不唯一：一个 kind 至多一个 builtin + 一个 extension（extension 生效） | :105, :181-183, :263-266 |
| `multiple` | boolean | 否 | 每次按 kind 打开都建独立内容；省略 = 每个 pane 里一个 kind 一个页面 | :106-107 |
| `keepMounted` | boolean | 否 | 隐藏/切会话/停靠时保留 body（不卸载）；默认 false | :108-109 |
| `patterns` | string[] | 否 | 资源地址 glob。**页面类型必须省略**：省略即「只能按 kind 打开，不认任何地址」 | :110-119 |
| `priority` | 'extension'\|'builtin'\|'fallback' | 否 | 默认 `extension`（rank 3，最高，可接管 builtin 的 kind）；builtin=2；fallback=1 | :120-121, :49-59 |
| `canOpen` | (address)=>boolean | 否 | 同步否决已匹配的地址，每次路由都会跑，必须便宜 | :122-128 |
| `title` | (address)=>string | 是 | chip 初始文本，开页时捕获进 layout 记录 | :129-134 |
| `guide` | SidebarRightGuideEntry[] | 否 | 引导页胶囊入口；不写就不出现在引导页 | :135-137, :64-90 |

`SidebarRightGuideEntry`（`:64-90`）：`{ commandId?, id: string, order: number, title: () => string, description?: () => string, icon?: ComponentType<IconProps> }`。同一次注册内 `id` 不许重复，否则抛 `duplicate guide entry id`（`:256-257`）。

排序规则（`README.md:88`）：`priority` 档位 → 匹配到的 pattern 长度 → 注册顺序；`canOpen` 负责把候选剔除。

### 1.4 阶段2 槽：`sidebar.right.pane.tab`

```ts
// src/client/contract/slots.ts:59-64
'sidebar.right.pane.tab': {
  kind: 'keyed'
  scope: 'session'
  hookContext: TabHookContext
  inject: SidebarRightTabInjected
}
```

- `kind:'keyed'` + `scope:'session'`：key 在会话内唯一，槽按会话分发。
- 注册形状（照 documentpreview 的活代码）：`ctx.slots.register({ name: 'sidebar.right.pane.tab', key: <definition.id>, ... }, BodyComponent)`。
- `inject: SidebarRightTabInjected`（`:218-220`）声明本槽给组件注入 `hooks.tabInfo`（类型 `SlotHookFactory<'sidebar.right.pane.tab', UseSidebarRightTabInfo>`）。
- `TabHookContext` 明确「never passed as tab component props」（`src/client/tab-info.ts:13`）—— 组件 props 里**没有** layout/actions，必须通过 hook 拿。
- `UseSidebarRightTabInfo()` 返回（`src/client/tab-info.ts:32-57`）：

```ts
{
  sidebar: { expanded, fullscreen },
  panel:   { id, isFloating },
  tab: { ...TabRecord, visible, navigation: {address, params, revision}, signal, actions, refreshShortcut }
}
```

tab 未提交时 `useTabInfo()` 直接抛 `sidebarRight: tab "X" is not committed in session "Y"`（`tab-info.ts:43-45`）→ 组件里必须容错。

### 1.5 打开方式（会话级 layout / tabDomain）

| 动作 | API | 证据 | 备注 |
| --- | --- | --- | --- |
| 按 kind 开页（当前会话） | `ctx.sidebarRight.openTab(kind, options?)` | service.ts:390-393 | 自动展开面板；无会话时 **throw** `sidebarRight: no session surface is mounted` |
| 按地址开页 | `ctx.sidebarRight.openResource(address, options?)` | service.ts:216-298 | 地址必须 `dsh-resource://...`，否则 throw |
| 指定会话开页 | `ctx.sidebarRight.openTabIn(sessionId, kind, options?)` | service.ts:416-419 | **不在 ISidebarRight 接口里**，但实例上有；要用需 `as any` 或走自身会话 |
| 展开/收起 | `toggleExpanded()` / `isExpanded()` / `close(tabId)` / `hide(tabId)` / `focus(tabId)` / `float(tabId)` / `dock(paneId)` / `split(paneId?)` | service.ts:216-298, README:103 | |
| 展示形态 | `ctx.layout.openRightbar(track: boolean, fullscreen: boolean)` / `closeRightbar()` | ui-layout src/client/service.ts:51, :98-99；README:39 | 席位的呈现由 layout 决定 |
| tab 域 | `ctx.sidebarRight.tabDomain`（`TabDomain`，`:327`, `:346`） | service.ts:327, :346 | 按 (Session, tab id) 保留 occurrence/navigation/AbortSignal/bound actions |
| 关页回调 | `registerCloseHandler(kind, handler)` | service.ts:317-321, README:114 | collapse/presentation/插件 dispose **不触发** |

**默认页规则**（`contract/seed.ts:26-33, :45-47`）：`pageAddress(kind) = 'sidebar://' + kind`；注册的 guide entry **恰好 1 个**时该类型为默认页，0 个或多个都落到 guide。→ 六个页签各带 1 个 guide entry 时，首次打开是 guide（六个胶囊），用户点哪个开哪个 —— 这正是我们要的导航形态。

**打开方式选项**（README:99-101）：`replaceTab`（占用当前页签）、`preferNewPane`、`destination: 'sidebar' | 'float'`。

### 1.6 最小可跑代码骨架

目标：在 50060 的右侧面板里出现 `lysmor.life` 一个页签，能打开、能显示真实数据、能降级。跑通后再复制成六个。

```js
// dsh-plugin/lysmor-companion/src/client.js —— 追加
// 1) 类型声明表：id 全局唯一，kind 用于 openTab
var LYSMOR_TABS = {
  overview: { id: 'dsh-lysmor-companion/tab/overview', kind: 'lysmor.overview', label: '概览', order: 60 },
  life:     { id: 'dsh-lysmor-companion/tab/life',     kind: 'lysmor.life',     label: '生命', order: 61 },
};

function lysmorTabDefinition(key) {
  var t = LYSMOR_TABS[key];
  return {
    id: t.id,
    kind: t.kind,
    keepMounted: true,           // 切走再回来保留 body，轮询与滚动位置不丢
    // patterns 故意省略：页面类型只按 kind 打开，不认 dsh-resource 地址
    title: function () { return t.label; },
    guide: [{ id: t.id + '/entry', order: t.order, title: function () { return t.label; },
             description: function () { return 'Lysmor · ' + t.label; } }],
  };
}

// 2) 页签体：从 props 里稳取 useTabInfo（拿不到也不炸）
function lysmorTabHook(props) {
  if (props && typeof props.useTabInfo === 'function') return props.useTabInfo;
  if (props && props.hooks && typeof props.hooks.tabInfo === 'function') return props.hooks.tabInfo;
  return null;
}

function makeTabBody(key, render) {
  return function LysmorTabBody(props) {
    var useTabInfo = lysmorTabHook(props);
    var info = null;
    if (useTabInfo) { try { info = useTabInfo(); } catch (e) { info = null; } }  // 未 committed 时抛错，吞掉
    var snap = useLysmorSnapshot(props && props.sessionId);   // 复用现有 8s 轮询 /workbench 的 store
    return jsx('div', { className: 'ls-panel', 'data-lysmor-tab': key }, render(snap, info));
  };
}

// 3) 两阶段注册（必须在 apply 里、必须包 ctx.effect）
function applyLysmorRightTabs(ctx) {
  ctx.inject(['slots', 'sidebarRightTabs'], function (scope) {
    Object.keys(LYSMOR_TABS).forEach(function (key) {
      var def = lysmorTabDefinition(key);
      scope.effect(function () { return scope.sidebarRightTabs.register(def); }, 'lysmor: tab type ' + def.id);
      scope.effect(function () {
        return scope.slots.inject('sidebar.right.pane.tab', function () {
          return scope.slots.register({ name: 'sidebar.right.pane.tab', key: def.id },
                                       makeTabBody(key, LYSMOR_RENDERERS[key]));
        });
      }, 'lysmor: tab body ' + def.id);
    });
  });
}

// 4) 打开入口：输入框坞加一个按钮 / 命令面板 / 概览页里的快捷跳转
function openLysmorTab(ctx, key) {
  try { ctx.sidebarRight.openTab(LYSMOR_TABS[key].kind); }
  catch (e) {
    // 无会话（hero 屏）：降级到左栏 main 槽的整页面板
    console.warn('[lysmor] sidebarRight unavailable:', e && e.message);
    ctx.commands && ctx.commands.execute && ctx.commands.execute('lysmor.panel.open');
  }
}

// 5) 挂进现有 apply（client.js:742-746）
function apply(ctx) {
  applyDock(ctx);
  try { applyPanel(ctx); } catch (e) { console.warn('[lysmor] panel failed', e); }
  try { applyLysmorRightTabs(ctx); } catch (e) { console.warn('[lysmor] right tabs failed', e); }  // 新增
}
```

实施注意（都是真坑）：

1. `ctx.inject(['slots','sidebarRightTabs'], fn)` 是 cordis 的延迟注入 —— 即使 `package.json` 的 `dsh.client.inject` 是空数组（现状 `[]`）也能晚绑定。**但**要保证 sidebar-right 包已被装载：`@deepseek-ai/dsh-web-app/package.json:129` 依赖 `dsh-client-ui-sidebar-right@0.2.2-rc.5`，50060 一定有。
2. 六个页签 = 六次 `register` + 六次 body 注册；**不要**共用一个 kind（同 kind 同 band 第二次注册直接抛 `already registered`）。
3. `guide` 六条 → 首次打开落在 guide（六胶囊），符合预期；若产品要求首屏直接是概览，则只给 overview 一条 guide entry（其余 5 个不写 guide），此时默认页就是 overview。
4. `.title` 槽本次不注册：页签名是静态中文，`title()` 捕获一次即可；将来要显示「生命 · 饥饿 0.35」再补。
5. 阶段3 首次跑起来后，用 `console.log(Object.keys(props))` 校准一次 hook 的 prop 名（本文给了双通道兜底，但真实名字要落进代码注释）。
6. 注册对象**不加** `inject` 字段：活证据里 documentpreview 的第二参就是 `() => ctx.slots.register({name:'sidebar.right.pane.tab', key: TEXTPREVIEW_ID, locale: NS, store, children:{...}}, TextPreview)`（`lib/client.js` 实测 grep），靠 `locale`/`store`/`children` 传上下文；需要额外 props 时才加 `inject`。

**验证骨架是否真跑通（阶段3 第一件事）**：

```bash
# 1) 插件路由仍活（50060 专属）
curl -s -o /dev/null -w '%{http_code} %{size_download}\n' http://127.0.0.1:50060/__lysmor-companion/workbench
# 2) 浏览器打开 http://127.0.0.1:50060 → 会话 → 右侧栏应出现 Lysmor guide（六胶囊）
# 3) 控制台无 'already registered' / 'no session surface is mounted'
```

### 1.7 已知限制（会影响设计，必须提前认）

`README.md:141-149` 原文要点 + 对我们的影响：

| 限制 | 原文要点 | 对六页签的影响 |
| --- | --- | --- |
| 布局仅浏览器本地 | layout 不同步 | 用户在 A 机开的页签，B 机看不到 —— 不是 bug，不要做跨端同步需求 |
| 无会话就没有右侧表面 | hero 屏右侧空白 | 首启/无会话时 `openTab` 抛错 → 必须保留左栏 main 槽整页入口作降级 |
| stacking 固定 | 无法调层叠顺序 | 页签内不要做多层浮层嵌套 |
| undo 不暴露 | 无撤销 API | 页签内的编辑动作（改配置）自己管确认/回滚 |
| 标题开页时固定 | 不注册 .title 槽就不变 | 动态标题必须走 `.title` 槽 |
| 无内容前进/后退栈 | 只有 navigation.revision | 页签内不要造「浏览器后退」语义 |

---

## 2. 总体接入架构

### 2.1 数据分层：端点优先，文件兜底

三条铁律（对应 captain 硬约束 2）：

1. **能用端点就不读文件**：服务在跑时读 API（真值、带计算、带时间戳）。
2. **文件只作回落**：端点不可用才读盘，且必须把「读的是哪个文件」显示出来。
3. **全都没有 = 诚实空态**：写清「缺什么 + 去哪生成 + 启动命令」，不写「暂无数据」四个字了事。

统一的三态判定（每页签顶部状态条）：

| 态 | 判定 | UI 表达 |
| --- | --- | --- |
| LIVE | 端点 200 且返回字段非空 | 绿色圆点 + 「数据源：<端点>」+ 时间戳 |
| FILE | 端点失败，文件存在 | 黄色圆点 + 「数据源：<文件绝对路径>」+ mtime |
| EMPTY | 端点失败且文件不存在 | 灰色圆点 + 空态文案 + 「怎么让它有数据」 |

### 2.2 iframe 策略（富交互）

captain 硬约束 4：优先 iframe，插件侧只做端口探活 + 给地址；若被阻断必须写阻塞点，不许假装接入。

**静态证据（已实测，非推断）**：

| 检查项 | 结果 |
| --- | --- |
| `curl -D - http://127.0.0.1:8005/` | HTTP/1.0 200，头里**无** `X-Frame-Options`、**无** `Content-Security-Policy`（只有 Server/Date/Content-Type/Cache-Control/Content-Length: 9084） |
| `curl -D - http://127.0.0.1:8002/` | 200 / 3644B，同样无 `X-Frame-Options` |
| 宿主侧 CSP | `grep -rn 'Content-Security-Policy\|frame-ancestors\|X-Frame-Options'` 在 `@deepseek-ai/dsh-host-webserver` 与 `@deepseek-ai/dsh-web-frontend` **0 命中** |
| 50060 根路径 | `/` 返回 401（需 cookie/token），但 `/__lysmor-companion/*` 无 token 直接 200 |

→ **静态上跨端口 iframe（50060 → 8005/8002/8006/8007）不被阻断**。但这是「静态无禁令」，不等于「浏览器里一定能加载」：Electron 桌面宿主、企业策略、mixed-content（若将来宿主走 https）都可能拦。**阶段5 必须真浏览器截图复验**，未复验前文档里一律写「静态无阻断，待浏览器复验」。

iframe 容器规范（每个富交互页签都用同一套）：

- 探活：插件侧 `GET <base>/` 超时 800ms（现有 `probePanels` `index.js:650` 只有 base+'/' 且没超时，需补 AbortController）。
- 在线：`<iframe src={base} sandbox="allow-scripts allow-same-origin allow-forms" referrerpolicy="no-referrer" loading="lazy" />`，高度 `100%`，`title` 必填（无障碍）。
- 离线：不渲染 iframe，渲染「原生统计卡（现有实现）+ 启动指引」。
- 加载失败兜底：`onError` / 5s 超时未 load → 切回原生卡并显示 `iframe 加载失败，已回退到本地视图`。
- 不假设 iframe 内可通信：跨端口 origin 不同，**不做 postMessage 双向协议**（当前服务端也没有），插件只单向展示。

### 2.3 六页签 → 数据源映射矩阵

| 页签 | 主源（端点） | 备源（文件） | 富交互（iframe） | 当前状态 |
| --- | --- | --- | --- | --- |
| 概览 | `GET 50060/__lysmor-companion/workbench`；鱼脑 `8791/api/push` | `~/.dsh/lysmor-companion/session-state.json` | 无 | 真数据（push 恒空） |
| 生命 | `GET 8005/api/state` | `data/state/life_state.json` → `data/state/mood_state.json` → `<fishRoot>/lifekernel/state/life_state.json` | `http://127.0.0.1:8005/`（live2d 页面） | 有真数据但未接 |
| 记忆 | `GET 8006/api/stats` `/api/recent` `/api/graph` | `data/livingmemory/livingmemory.db`、`<fishRoot>/lifekernel/state/standalone_chat.db` | `http://127.0.0.1:8006/`（星图） | 服务未起、DB 不存在 |
| 大平层 | `GET 8007/api/house`、`/plan.json` | `code/houseviz/plan.json`（示例）、`code/houseviz/house-state.json`（不存在） | `http://127.0.0.1:8007/3d`（three.html） | 服务未起、state 缺失 |
| 画廊 | 目录扫描 → `GET 8002/api/doodles`、`/art/<name>` | 四路径解析（见 G-10） | `http://127.0.0.1:8002/` | 三路径分裂、全不存在 |
| 配置 | `GET/POST 50060/__lysmor-companion/config`、`/config/restore-fish` | `~/.dsh/lysmor-companion/config.json` | 无 | 真数据 |

### 2.4 页签内部结构（统一）

每个页签体固定三段，避免六个页面各写一套：

1. **状态条**：三态圆点 + 数据源（端点 URL 或文件绝对路径）+ 刷新时间 + 「重试」按钮。
2. **主体**：原生卡（默认）或 iframe（在线且用户切到「富视图」）。
3. **脚注**：`数据来源：<真实路径/端点>`，可复制。

---

## 3. 缺口接入设计（G-01 … G-26）

列定义：【接入点】改哪里 ·【数据来源】真值从哪来（文件:行号 或 端点）·【空态文案】没数据时说人话 ·【降级方案】源不可用时怎么办。

### 3.1 P0（阻塞验收）

| 缺口 | 接入点 | 数据来源 | 空态文案 | 降级方案 |
| --- | --- | --- | --- | --- |
| **G-01** 靶机/加载 | 部署与所有验收脚本 | `dsh web --port 50060`（PID 63732）；`/__lysmor-companion/workbench` 200/4128B | 不适用（环境项） | 50054 需重启桌面宿主才加载插件；所有脚本/文档 base URL 钉死 `http://127.0.0.1:50060` |
| **G-02** 五面板只探端口不嵌入 | `src/index.js:650` `probePanels` 改为返回 `{port, online, url, latencyMs}`；新页签体加 iframe 容器（1.6 骨架 + 2.2 规范） | `GET http://127.0.0.1:<port>/`（8005 实测 200/9084B、8002 200/3644B） | 「<名称>面板服务未启动（端口 <port>）」+ 启动命令 + 端口 | 保留现有原生统计卡；iframe `onError`/5s 超时回退 |
| **G-03** 8006/8007/8009 未启动 | 同上，探活结果驱动 UI；hub 作为可选聚合入口 | 8006 `code/brainviz/server.py:35`、8007 `code/houseviz/server.py:48`、8009 `code/hub/server.py:30` | 「brainviz 未启动：在 <repo> 执行 `python -m brainviz.server`（PORT 8006）」；houseviz 同理；hub 同理 | 直连单面板，不依赖 hub 反代（hub `:530-606`） |
| **G-04** 生命页读文件不读 8005 | `src/index.js:469-485` `buildWorkbench` 的 life 段：先 `GET http://127.0.0.1:8005/api/state`（800ms 超时），失败再走 `lifeCands` | `code/lifeviz/server.py:469-478`（`/api/state`，200/2718B，字段见 0 节） | 「生命服务未启动，且本机没有 life_state.json」+ 列三条候选路径 + 启动命令 | 文件回落 `data/state/life_state.json` / `data/state/mood_state.json` / `<fishRoot>/lifekernel/state/life_state.json` |
| **G-05** mood_state 缺失 + `break` 短路 | `src/index.js:480-485` 改为「收集全部命中」而不是第一个就 break；返回 `life.sources[]` 让 UI 显示全部找到的源 | 同上（端点优先后，文件只作备源） | 「只找到 <n> 个状态源：<列表>」 | 无源时三态 EMPTY |
| **G-06** 只画 \|v\|<=1.5 顶层数值、丢字符串 | `src/client.js:365-391` LifePane + `:250-256` flattenNums：字符串单独走「文本字段」区，保留 `hunger_text`/`axes.dominant`/`last_meal_name`；数值按 `axes` 分组渲染 | 8005 state 全字段（含 `axes{sympathetic…dominant}`、`valence`、`mortality`） | 「8005 返回了 state 但没有可展示字段（字段清单见原始 JSON）」 | 原样 `JSON.stringify(state, null, 2)` 折叠展示 |
| **G-07** livingmemory.db 缺失 | `src/index.js:486-492` memory 段：先 `GET 8006/api/stats` + `/api/recent?limit=20`，失败再 `statIf` 两个 DB 候选 | `code/brainviz/server.py:463-481`；DB 路径 `code/brainviz/server.py:32` | 「长期记忆库尚未生成（livingmemory.db 不存在），且 brainviz 未启动」+ 两候选路径 + 启动命令 | 只显示 `standalone_chat.db` 真实体量（12288B）+ 今日 turns，并标「仅对话库，非长期记忆」 |
| **G-08** brainviz 六 API 零接入 | 记忆页新增「星图/衰减/最近」三块；iframe 嵌 `8006/` 作富视图 | `/api/graph`（nodes+links）、`/api/stats`、`/api/decay`、`/api/recent`、`/api/search?q=`、`/api/node?id=`（`code/brainviz/server.py:469-481`） | 「brainviz 未启动，星图需要它：`python -m brainviz.server`」 | 统计卡（DB 体量 + turns）+ iframe 探活失败回退 |
| **G-09** plan.json 是示例布局、house-state 缺失 | `src/client.js:435-486` HousePane：读 `plan.data._说明` 或 `plan.data.example === true` 时渲染「示例布局」徽标；新增 `GET 8007/api/house` 取真实 state | `code/houseviz/plan.json`（3490B，内含「通用示例布局」说明）；`GET 8007/api/house`（`server.py:942-943`）；`house-state.json`（`server.py:743` 写入） | 「这是仓库自带的通用示例布局，不是她的真实房间」+ 「house-state.json 不存在：houseviz 未运行过」 | 静态平面图 + 明确徽标；不做「假装 3D」 |
| **G-10** 画廊三路径分裂 | `src/index.js:495-509` gallery 段 + `:541-556` `/asset`：统一解析 `LYSMOR_GALLERY` → `data/art/gallery` → `runtime/fish_runtime/art/gallery` → `code/art/gallery`，命中即用；`/asset` 用同一解析结果而不是写死 | 四候选目录（实测全部 MISSING）；`code/art/gallery_server.py:17`（`GALLERY=data/art/gallery`）、`:111-134`（`/api/doodles`、`/art/<name>`） | 「画廊目录不存在，已检查 4 个候选：<四条绝对路径>」+ 「画作由 <make_art.py 所在 code/art> 生成；鱼脑期望 `runtime/fish_runtime/art/`」 | 8002 `/api/doodles` 兜底（服务未起则纯空态） |
| **G-11** 无大图/详情/分组、`/art/<name>` 未代理 | `src/client.js:487-507` GalleryPane 加 lightbox（点击 figure 放大，Esc 关闭）+ 文件名/尺寸/时间元信息；`/asset` 支持 `?dir=` 受控白名单 | `it.url` = `/__lysmor-companion/asset?name=<basename>`（`index.js:496-509`）；8002 `/art/<name>`（`gallery_server.py:111-134`） | 同 G-10 | 原 `figure>img` 不变 |
| **G-15** `/api/draw` 500、`runtime/fish_runtime/art/make_art.py` 不存在 | **不改**；画廊页「出画」按钮置灰 + 原因 | 实测：`runtime/fish_runtime/art/` 不存在；但 `code/art/make_art.py` **存在**（`ls code/art` 实测）→ 根因是**路径分裂**不是缺实现 | 「出画不可用：鱼脑期望 `runtime/fish_runtime/art/make_art.py`，实际实现只在 `code/art/make_art.py`（路径不一致，非缺功能）」 | 按钮 disabled + tooltip；**禁止占位图** |

### 3.2 P1（核心功能真数据）

| 缺口 | 接入点 | 数据来源 | 空态文案 | 降级方案 |
| --- | --- | --- | --- | --- |
| **G-12** 主动消息恒空 | 概览 `src/client.js:346-357` + 轮询 `src/index.js:663-712`；`push` 已有通路 | 鱼脑 `GET 8791/api/push?since=`（`bridge.js:100-107`）；实测 `items=[]` | 现有文案保留：「暂无主动消息。她会在满足不打扰条件时主动开口；通知桥每 6 秒轮询一次。」 | 显示「最近轮询时间 + pollOkAt」证明链路活着（已有 `pollOkAt`） |
| **G-13** `/api/system-alert`、`/api/screen` 未接 | 概览新增「系统告警」卡（折叠）；数据缺省不占位 | 鱼脑两端点（T1 记 `standalone_webchat.py` 内，**本阶段未复核行号 → 标待复核**） | 「鱼脑未提供该端点」 | 不显示卡片（比显示空卡诚实） |
| **G-14** 六页签全只读 | 各页签操作条：生命「刷新」、记忆「检索」、配置「保存」；写通路见 G-17/G-19 | `POST 50060/__lysmor-companion/rational`（`index.js:339`，已有）；`POST /config`（`:426`）；`/config/restore-fish`（`:452`） | 操作失败显示真实错误码与端点 | 只读模式（现状） |
| **G-16** 绑定/理智只在输入框坞 | 概览页顶部复用 `RationalButton`（`client.js:46`）；`GET /rational?session=`（`:55`） | 同左 | 「未连接会话」 | 坞内不变 |
| **G-17** `_memfix`/`_add_reminder` 未暴露 | 记忆页操作按钮 → 新增 `POST /__lysmor-companion/send`（转发 `bridge.js:122-127` `POST /api/send`） | `bridge.js:127` | 「鱼脑未启动（8791），指令发不出去」 | 按钮 disabled + 原因 |
| **G-18** 轮询写死 6000/8000 | `src/index.js:712`（6000 常量）改读 `config.proactive.pollMs`；`src/client.js:521`（8000）同样 | `~/.dsh/lysmor-companion/config.json` 的 `proactive.pollMs: 6000` | 不适用 | 读不到 config 用默认 6000/8000 |
| **G-19** `autoApply=false`、`llm_config.json` api_base 钉死 50060 | 配置页显示当前 `api_base` 与实际探测结果；不自动改 | `runtime/fish_runtime/llm_config.json`、`~/.dsh/lysmor-companion/config.json` | 「鱼脑 llm_config 指向 <base>；当前宿主端口 <port>，不一致时补全可能失败」 | 只在 UI 提示，不擅自改用户文件 |
| **G-20** 配置页无连通性自检 | `LysmorConfigPane`（`client.js:558-722`）加「自检」按钮 → 新增 `GET /__lysmor-companion/selftest`（插件内逐个探测：8791 health、8005 state、8006 stats、8007 api/house、8002 api/doodles、LLM 代理） | 各端点（真实 200/耗时/错误） | 每行显示 `✓ 200 · 42ms` 或 `✗ ECONNREFUSED` | 单点失败不影响其它行 |
| **G-21** 故障无降级无重连 | 轮询环 `src/index.js:663-712` 已有 `pollError`，补「手动重试」按钮 → `POST /__lysmor-companion/refresh` | 现有 `pollError/pollOkAt` 字段（`:510-529`） | 「连接中断于 <时间>，最后一次成功 <时间>」+ 重试 | 保留 last-known 数据并标注「数据可能过期」 |
| **G-22** hub 未启动 | 可选聚合入口：iframe `8009`；不依赖它 | `code/hub/server.py:30`（PORT）、`:47-49`（面板清单）、`:530-606`（反代） | 「hub 未启动：`python -m hub.server`（PORT 8009）」 | 直连各面板端口 |
| **G-23** 两套并行实现 | `src/index.js:277-314`（`route()` 旧 fetch 面）与 `:338-632`（webServer 面）并存；决策：**新代码只走 webServer**，旧面标 deprecated 并在注释写迁移映射 | `/api/lysmor/health|today-summary|send`（`:288/:292/:296`） | 不适用 | 旧面保留但不再扩展 |
| **G-24** gate_token 链路不完整 | 生命/记忆写操作前校验 `data/gate_token.txt`（24B，实测内容 `XjBOSXwZDQrjCS97xFEZkA`）；`bridge.js:65` `authHeaders` 已有 | `code/tools/gate.py`、`data/gate_token.txt` | 「未配置口令：缺 data/gate_token.txt」 | 本地回环免口令（现状） |
| **G-25** 错误上报只做一半 | `ERROR_REPORT_FILE`（T1 记 `standalone_webchat.py:52`，**未复核 → 标待复核**）；插件侧 `pollError` 卡已可用 | 左 | 「执行出错：<真实错误文本>」 | 插件 `pollError` 卡（已有） |
| **G-26** 无浏览器级截图验证 | 阶段5：50060 + 六页签逐个截图 + iframe 加载断言 | Playwright/浏览器手测 | 不适用 | 无 |

---

## 4. 宿主不支持 / 代价过高清单（阻塞点）

这些**不做**，写清原因与替代。禁止用占位数据糊过去。

| # | 项 | 为什么不做 / 阻塞点 | 证据 | 替代 |
| --- | --- | --- | --- | --- |
| B-1 | 无会话（hero 屏）右侧开页 | 宿主明确无右侧表面；`openTab` 直接 throw | `README.md:141-149`「no session, no right surface」；`service.ts:390-393` throw `no session surface is mounted` | 保留左栏 `main` 槽整页（`client.js:726-735` 现状），按钮 catch 后降级 |
| B-2 | 自定义 pane 级按钮 / 收起态控件 | 宿主没开这两个座 | `README.md:90`「No seat exists yet for pane-level actions or the collapsed-state control」 | 把动作放进页签体内部（我们的操作条） |
| B-3 | 页签「后退/前进」栈 | 宿主只有 `navigation.revision`，无前进后退栈 | `README.md:149` | 页签内自己做局部的层级返回按钮 |
| B-4 | 跨端同步页签布局 | 布局仅浏览器本地 | `README.md:141-143` | 不做；文档写明 |
| B-5 | 动态页签名 | 不注册 `.title` 槽标题开页即固定 | `README.md:147`、`slots.ts:65-78` | 需要时注册 `.title` 槽（阶段4 可选） |
| B-6 | `/api/draw` 出画 | 实测 500；鱼脑期望路径 `runtime/fish_runtime/art/make_art.py` 不存在（实现只在 `code/art/make_art.py`） | `ls runtime/fish_runtime/art` → No such file；`ls code/art` → 有 make_art.py | 按钮置灰 + 原因文案；**不做占位图** |
| B-7 | 大平层真实房间数据 | `house-state.json` 不存在；`plan.json` 是仓库示例 | `ls code/houseviz/house-state.json` → ENOENT；`plan.json` 内含「通用示例布局」说明 | 静态平面图 + 「示例布局」徽标；等 houseviz 跑过一次再显示真实 state |
| B-8 | 长期记忆真数据 | `livingmemory.db` 不存在；8006 未启动 | `ls data/livingmemory` → 不存在；curl 8006 失败 | 统计卡 + 空态 + 启动指引（G-07/G-08） |
| B-9 | 画廊真画作 | 四个候选目录全部不存在 | `ls` 实测 | 空态列四路径；不生成假图 |
| B-10 | iframe 内双向通信 | 跨端口 origin 不同，服务端无 postMessage 协议 | 8002/8005 是 `BaseHTTP` 静态服务 | 单向展示；要交互就走插件自己的 HTTP 面 |
| B-11 | 在 50054 验收 | 桌面宿主进程早于插件启动，未加载 | T1：启动 2026-12-12 13:03:01 vs 插件 12-14 12:03 | 用户重启宿主后才能验收；本阶段一律 50060 |

---

## 5. 阶段3-5 落地顺序（可执行）

**阶段3 · 契约打通 + 生命页真数据（最高优先）**

1. 按 1.6 骨架注册 **1 个** `lysmor.life` 页签，浏览器验证能开、能关、切会话不炸。
2. `buildWorkbench` 生命段改端点优先（G-04/G-05）：`8005/api/state` → 文件回落。
3. LifePane 重写（G-06）：数值分组（情绪/激素/轴）+ 文本字段 + 来源标注。
4. 验收：`curl 50060/__lysmor-companion/workbench | jq .life` 应出现 `source: 'http://127.0.0.1:8005/api/state'` 与 `hunger_text`。

**阶段4 · 六页签搬家 + 空态/降级**

5. 复制骨架到 6 个 tab；概览从 `main` 槽搬到右侧（左栏保留入口）。
6. 记忆（G-07/G-08）、大平层（G-09）、画廊（G-10/G-11）三页按表实现端点优先 + 空态 + iframe 探活。
7. 配置页自检（G-20）+ 轮询可配（G-18）+ 重试（G-21）。
8. 验收：六页签每个在 50060 里点开一次，控制台无 error，每页脚注显示真实数据源。

**阶段5 · 真浏览器实测 + 截图证据**

9. 50060 里逐页签截图（含空态与 iframe 在线态）；iframe 加载失败路径也要截一张。
10. 子代理用例在 `dsh web`（50060）实测通过，产出截图与 workbench JSON 快照作证据。

---

## 6. 证据索引

**宿主契约**
- `@deepseek-ai/dsh-client-ui-sidebar-right/README.md:39, 80-90, 95, 99-101, 103, 110, 114, 127, 141-149`
- `src/client/tab-registry.ts:49-59`（priority RANKS）、`:64-90`（guide entry）、`:94-139`（definition）、`:245-300`（register 校验）、`:379-395`（claim）
- `src/client/contract/slots.ts:43-98`（rightbar/rightbar.session/pane.tab/pane.tab.title/guide 槽）、`:218-220`（SidebarRightTabInjected）
- `src/client/service.ts:216-298`（ISidebarRight）、`:317-321`、`:327`、`:346`、`:371-373`、`:390-393`、`:403-406`、`:416-419`
- `src/client/tab-info.ts:13`（TabHookContext 不进 props）、`:27-57`（tabInfoFactory/useTabInfo 返回体）、`:43-45`（未 committed 抛错）
- `src/client/contract/seed.ts:26-33, 45-47`（默认页规则、pageAddress）
- `src/client/index.ts:182-183, 232, 233-264, 290-304`（provide/槽声明/两阶段示范）
- `@deepseek-ai/dsh-client-ui-sidebar-documentpreview/lib/client.js`（第三方实证）
- `@deepseek-ai/dsh-web-app/package.json:129`、`~/.dsh/profiles/web/package.json:14-15`（装载链）

**插件侧**
- `dsh-plugin/lysmor-companion/src/index.js:277-314`（旧 fetch 面）、`:339/:371/:426/:452/:532/:541/:561`（webServer 路由）、`:469-529`（buildWorkbench）、`:541-556`（/asset）、`:650`（probePanels）、`:663-712`（轮询环）
- `dsh-plugin/lysmor-companion/src/client.js:7/:16/:46/:55/:73/:115-117/:250-256/:260/:270/:277/:283/:365/:393/:435/:487/:508/:521/:525/:558/:724-746`
- `dsh-plugin/lysmor-companion/src/bridge.js:35/:52/:65/:83/:89/:100-107/:109/:116/:122-127`

**面板服务**
- `code/lifeviz/server.py:20, 466, 469-478`
- `code/brainviz/server.py:32, 35, 463, 469-481`
- `code/houseviz/server.py:48, 743, 894-968`
- `code/art/gallery_server.py:17, 18, 111-134`
- `code/hub/server.py:30, 47-49, 530-606`
- 鱼脑实际路径：`runtime/fish_runtime/lifekernel/standalone_webchat.py`（不在 `runtime/fish_runtime/` 根下）

**待复核（本阶段未取证，阶段3 补）**
- 鱼脑 `/api/system-alert`、`/api/screen` 的精确行号（G-13）
- `ERROR_REPORT_FILE` 的精确行号（G-25）
- 50060 下 iframe 真浏览器加载结果（CSP 静态无禁令 ≠ 浏览器必可加载）