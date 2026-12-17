# t6 验收评审：六页签（概览/生命/记忆/大平层/画廊/配置）右侧面板接入

- 评审人：reviewer（独立于 t3/t4/t5 实施者与 t5 测试者）
- 评审对象：t4 阶段4 完整接入 + t3 骨架 + t5 测试验证，交付物 `docs/plugin-verification-report.md`
- 评审方式：只读复核源码 + 独立复跑测试 + 自起 dsh web 实例做浏览器实测 + 直连各数据源交叉核对（未修改任何被测源码）
- 结论：**verdict = pass**（六页签验收项全部成立；另有 3 条低 severity 文档/口径问题与 2 条环境披露，均不阻塞阶段验收）

## 0. 环境与靶机（与 t5 不同，独立起飞）

| 项 | 值 |
| --- | --- |
| 复验宿主管口 | `dsh --profile web --port 55190 --no-open`（我用的一次性实例，非 t5 的 55180） |
| 浏览器 | bsk 0.3.2 驱动本机 Chrome（实例 72d07345），视口 1600×1000，session `lpap` |
| 会话 | 新建空会话（web profile），未绑定 Lysmor 会话 |
| 截图 | `docs/verify/review-t6/01-概览.png … 06-配置.png`（6 张，2854×1406，生成于 08:49） |
| 复验后处置 | 已 `bsk session stop` + kill 55190 实例；端口已确认 000 |

对照：t5 的 GUI 证据跑在 55180（`tests/evidence/gui/panes.json`）。两套证据来自不同实例、不同时间、不同操作者，结论一致。

## 1. 验收表（模块 — 功能 — 在 dsh web 中的验证方式 — 实测结果）

### 1.1 跨页签（注册形态与宿主契约）

| 模块 | 功能 | 验证方式 | 实测结果 |
| --- | --- | --- | --- |
| 右侧面板接入 | 六页签独立注册 | `bsk evaluate` 读 `[role=tab]` 文本与 aria-selected | 6 个独立页签：概览/生命/记忆/大平层/画廊/配置；任一时刻仅 1 个 `aria-selected=true` |
| 位置 | 是否在右侧面板而非主区 | 读活动面板 rect 与 innerWidth | `rect=[872,38,713,743]`，`innerWidth=1585` → 右半区；主区会话仍可见（截图 01–06 左侧对话完整） |
| 打开入口 | 输入框坞按钮 | 点 `[data-lysmor-open=pane]` | 点击后概览页签 `aria-selected=true`，`.lysmor-wb` 挂载=1 |
| 页签切换 | 页内导航二次入口 | 依次点 `[data-pane=life|memory|house|gallery|config]` | 5 次点击全部 `clicked-*`，选中项随之切换，无控制台异常 |
| 宿主契约 | 是否绕过 sidebar-right 契约 | 读 `D:/DSH/resources/app/dsh/node_modules/@deepseek-ai/dsh-client-ui-sidebar-right/README.md`「Extension seats」原文 | 插件用 `ctx.sidebarRightTabs.register({id,kind,title,guide?})` + `slots.register({name:'sidebar.right.pane.tab', key:definition.id})` + Body 内 `useTabInfo()`，与 README 逐条一致；page 类型不写 `patterns`（测试亦断言 `patterns===undefined`） |

### 1.2 概览（overview）

| 功能 | 验证方式 | 实测结果 |
| --- | --- | --- |
| 三态灯 / 桥信息 | 读 `.lysmor-wb` 文本 | 「桥 standalone · D:\\DSH-PLUGIN\\Lysmor\\data / 运行正常」；`/workbench` 返回 `triState=green`、`proactive.live=true` |
| 今日轮次 / 主动消息 / 绑定 / 理智 | 同上 | 「0 今日对话轮次 2026-12-15」「0 主动消息 暂无」「未绑定 本会话」「绝对理智模式：关」；`/workbench` `today.turns=0`、`push=[]` |
| 计数卡：房间 / 画作 / 记忆 | 同上 + 源数据核对 | 「7 房间」「0 画作」「15 记忆条目 库 92.0 KB」；plan.json rooms=7、`data/art/gallery` 0 文件、sqlite documents=15 |
| 生命数值条 | 同上 + 8005 直连 | hunger 0.35 / dopamine 0.50 / oxytocin 0.45 / cortisol 0.20 / serotonin 0.65，与 `8005 /api/state` 完全一致 |
| 轮询刷新 | 文本时间戳 + 代码 | 「桥 standalone · 轮询 08:49」；`src/client.js` 单条 8s 轮询 `/workbench`，页面停留期间时间戳推进 |

### 1.3 生命（life）

| 功能 | 验证方式 | 实测结果 |
| --- | --- | --- |
| 实时端点取数 | 读文本 + `curl 8005/api/state` | 「数据来源 实时端点 http://127.0.0.1:8005/api/state · 拉取于 08:49」；端到端一致 |
| 数值渲染（20 项） | 读文本 | hunger 0.35、hunger_stress 0.00、dopamine 0.50、oxytocin 0.45、cortisol 0.20、serotonin 0.65、noradrenaline 0.50、energy 0.50、crh 0.15、acth 0.15、adrenaline 0.05、acetylcholine 0.45、endorphin 0.45、vasopressin 0.30 全部有值，无 `undefined/NaN/—` |
| 字段完整性 | 独立统计 8005 载荷 | `topKeys=126`；`/workbench` 同报 `fields=126`（报告「126 字段」属实） |
| 其他数值卡 | 读文本 | core_temp 36.6、cycle_len 30 |
| 文件回落链路说明 | 读文本 | 明示三级回落：`data/state/life_state.json → data/state/mood_state.json → runtime/fish_runtime/lifekernel/state/life_state.json`；当前 `kind=endpoint`，未走回落（三文件确实缺失，与本机实况一致） |

### 1.4 记忆（memory）

| 功能 | 验证方式 | 实测结果 |
| --- | --- | --- |
| DB 直读条目 | 读文本 + 独立 `node:sqlite` 只读查询 | 「长期记忆条目 · 共 15 条 库内直读 来源：…\\data\\livingmemory\\livingmemory.db（只读打开 documents 表）」；独立 `SELECT COUNT(*)` = **15** |
| 条目内容真实 | 逐字比对 | 页内最新两条「她：就一句话：你难受的时候，我一点想笑的心思都没有 2026-12-14 15:02:25」「我：用一句话说说你现在的心情」与 sqlite `id=15/14` 文本逐字相同 |
| 库文件元信息 | 读文本 + 文件系统 | 92.0 KB / 更新于 2026-12-14；`livingmemory.db` 94208B、mtime 一致 |
| 图谱节点/边/原子 | 读文本 + `curl 8006/api/stats` | 「图谱节点 0 · 边 0 · 原子 0」；8006 实际返回 `{"nodes":0,"edges":0,"atoms":0,"memories":15}` —— 真实 0，不是 mock |
| 端点补充计数 | 读文本 + 代码 | 「端点另有 6 条」来自 `mem.endpointItems`（client.js:548） |

### 1.5 大平层（house）

| 功能 | 验证方式 | 实测结果 |
| --- | --- | --- |
| 实时状态 | 读文本 + `curl 8007/api/house` | 「来源 http://127.0.0.1:8007/api/house · 场景时钟 08:49（morning）」；她 TA·living、正在 晒太阳、位置 6.4 / 1.2、心情 平静 valence 0 energy 0.5 |
| 平面布局渲染 | 截图 04 + 读文本 | SVG 渲染 12×8 米、7 个房间（客厅/厨房/卧室/书房/卫生间/阳台/玄关）与 12 件家具；房间几何来自 `code/houseviz/plan.json` |
| 数据来源披露 | 读文本 | 「布局来源：…\\code\\houseviz\\plan.json」「房间几何来自 …（示例布局）；她在哪个房间、在做什么来自 http://127.0.0.1:8007/api/house」——示例布局有明示 |
| 徽标行为 | 读源码 + 实测 | `client.js:635/661` 的「示例布局」徽标条件是 `plan.isSample && !live`；有 live 时不显示徽标，但 `client.js:662` 文案仍写「（示例布局）」→ 披露未丢（见 F3 备注） |

### 1.6 画廊（gallery）

| 功能 | 验证方式 | 实测结果 |
| --- | --- | --- |
| 真实目录扫描 | 读文本 + `ls data/art/gallery` | 「画作 · 共 0 张 真实计数」「扫描目录：…\\data\\art\\gallery（data/art/gallery）」；目录存在、0 个文件，与计数一致 |
| 空态是否诚实 | 读文本 | 「目录存在，当前 0 张画作（画作由鱼脑生图写入；本页是真实目录扫描计数）」——说明原因与口径，无占位图 |
| 画廊服务地址 | 读文本 + `curl 8002` | 「画廊服务：http://127.0.0.1:8002/」取自 `config.panels.gallery`；8002 实测 200 |
| 解析顺序披露 | 源码 :686 | 空态 hint 明示四级解析顺序，与 `src/index.js` gallery 四级链一致 |

### 1.7 配置（config）

| 功能 | 验证方式 | 实测结果 |
| --- | --- | --- |
| 读配置 | 读文本 + `GET /__lysmor-companion/config` | 文本给出配置文件绝对路径；GET 200 / 6590B，`configPath=C:\\Users\\Administrator\\.dsh\\lysmor-companion\\config.json` |
| DSH provider/模型清单 | 读文本 + `hostModels` | 文本「DSH 已注册 4 个 provider，共 1 个模型」（web profile 实况：scm 1 个，其余 3 provider 0 个）；桌面宿主 55152 为 4 provider / **17** model（`token-yyrd:16, scm:1`）——同一接口按 profile 返回真值 |
| 表单交互 | 读源码 + 实测渲染 | provider 下拉、模型 id、maxTokens、temperature、topP、checkbox，三按钮「保存并写入鱼脑 / 恢复鱼脑原配置 / 重新读取」（client.js:843–919） |
| 保存并写入鱼脑 | **实测 POST 脏值** | POST `topP=3.7, maxTokens=520` → `{ok:true, fixes:[{key:"model.topP", from:3.7, to:1}]}`；落盘后 `topP=1, maxTokens=520`（值域修正真的生效） |
| 幂等/可回退 | 实测再 POST 原配置 | `fixes:[]`，`config.json` 与测试前**逐字节相同** |
| 鱼脑同步 | 实测观察文件 | `fishSync` 重写 `runtime/fish_runtime/llm_config.json`：`api_base=http://127.0.0.1:55152/__lysmor-companion/llm/v1`（见 F4 披露） |

## 2. 独立复跑（不接受转述，自己跑）

    $ cd dsh-plugin/lysmor-companion && node --test tests/
    1..17
    # tests 17
    # pass 17
    # fail 0
    # cancelled 0
    # skipped 0
    # duration_ms 188.72
    EXIT=0

与 t5 的 `tests/evidence/final-verify.log`（`# pass 17 / # duration_ms 209.957`）一致；duration 差异属正常抖动。

## 3. 报告数字 vs 原始证据（逐条核对）

| 报告声称 | 原始证据（我打开的文件） | 判定 |
| --- | --- | --- |
| 17/17 用例通过 | `tests/evidence/final-verify.log`：`1..17 / # pass 17 / # fail 0`；我复跑同为 17/17 | ✅ 一致 |
| 注入 2160/2160（A120/B1920/C100/D20，缺失率 0.00%） | 同 log：四档 120/1920/100/20 相加=2160，缺失率 0.00%；`tests/evidence/injection-results.json` 落盘 | ✅ 一致 |
| chain 216/218 = 99.08%（long 105/105、short 42/42、english 15/15、paraphrase 54/56） | `tests/evidence/recall/measure-recall-after-fix.log` 逐行命中 | ✅ 一致 |
| captain 102/102、108 条话题 108/108（lexical 对照 83/108） | 同上 log（captain 段）+ `recall-llm-after-fix.log`（108/108、83/108=76.85%） | ✅ 一致 |
| 修复前 213/218=97.71%，hybrid 210/218、fts 71/218 修复前后不变 | `tests/evidence/recall/measure-recall-attempt3.log`：213/218、210/218、71/218；after-fix log 仍为 210/218、71/218 | ✅ 一致（且证明提升来自 chain 而非测量漂移） |
| 六页签 6/6 PASS、右侧 tabStrip 六个独立页签 | `tests/evidence/gui/panes.json`（55180，tabCount 6、passed 6、每页 selected=true、rect x=681 w=475）+ 6 张 PNG；我另在 55190 独立复现 6/6 | ✅ 一致（两套独立证据） |
| 55152 `/__lysmor-companion/panel` 200 | `curl` 实测 panel=200、config=200、workbench=200 | ✅ 一致 |
| 「217/218（implementer 复跑）」 | 全仓 grep：仅出现在报告正文，`tests/evidence/` 下**无对应产物** | ⚠️ 见 F2 |
| §6 #7「beliefs.jsonl 全仓无 .py 读取点」 | grep 命中 `runtime/fishpack.py:27`、`runtime/fish_migrate.py:91,192`、`runtime/fish_seed.py:154`、`code/tools/persona_guard.py:17`（插件 `src/persona.js:106` 还计数） | ⚠️ 见 F1 |

§6 其余遗留缺陷复核（我逐条查证）：

| 报告条目 | 我的取证 | 判定 |
| --- | --- | --- |
| 鱼脑读不到 data/livingmemory 的 15 条 | `runtime/fish_runtime/livingmemory/` 为空目录（仅 . / ..）；`standalone_webchat.py:48` CHAT 指向 `DATA_ROOT/livingmemory/conversations.db`，`memory_recall.py:202` 缺库即抛 | ✅ 属实 |
| traits.json 与 life_state 不同步 | `data/state/persona/traits.json`：0.78/0.86/0.58；`8005 /api/state`：trait_warmth/sensitivity/resilience 全 0.5；`mood_prompt_core.py:1021-1023` 用 `state.get("trait_warmth", 0.5)` | ✅ 属实（性格句走中性档） |
| identity.txt 不生效 | `chat_context.py:58-59` 先读 `identity_anchor.txt`，命中即返回 | ✅ 属实 |
| 画廊 0 张 / 图谱 0 节点 | 目录 0 文件；8006 `nodes:0,edges:0,atoms:0` | ✅ 属实 |

## 4. 占位数据 / 假数据 / 未接链路 / 契约冲突排查

| 检查 | 方法 | 结果 |
| --- | --- | --- |
| 硬编码假数据 | `grep -nE "mock|fake|TODO|FIXME|占位|示例数据" src/client.js` | 仅 2 处：`673` 注释（说明真实 0 不放占位图）、`858` 输入框 placeholder 文案；**无 mock 数据源** |
| UI 数字是否有源 | 概览/生命/记忆/大平层/画廊 五个页签逐项对回 `/workbench`、8005、8006、8007、sqlite、目录扫描 | 全部可溯源；未见前端自造数字 |
| 空态是否伪装成有数据 | 画廊 0 张、图谱 0、push 0、示例布局 | 均显式写明原因与来源（「真实计数」「目录存在」「示例布局」「暂无」），无假图表/假列表 |
| 未接链路的死 UI | 逐页看是否有“点了没反应”的控件 | 六页签内可交互项 = 页内导航按钮 + 配置表单/三按钮；其余为只读展示（与 t2 设计一致，无残留 “即将上线” 类死按钮） |
| 与宿主契约冲突 | 对照 sidebar-right README + 无会话行为 | 未见冲突；无会话时坞按钮不出现（宿主「Without a session there is no button and no panel」），插件 `openPane` 有 try/catch 回落，符合宿主约束 |

## 5. Findings（低 severity，不阻塞阶段验收，但需在最终交付前处理）

| id | severity | problem | requiredFix |
| --- | --- | --- | --- |
| F1 | low | 报告 §6 #7 与 §9 称「beliefs.jsonl 全仓无读取点 / 无 .py 读取」，与 grep 事实不符：`runtime/fishpack.py:27`（打包清单+哈希）、`runtime/fish_migrate.py:91,192`（迁移）、`runtime/fish_seed.py:154`（播种写入）、`code/tools/persona_guard.py:17`（守卫工具）都读了它；插件 `src/persona.js:106` 也读（只取行数） | 把措辞改成「有多处读取（打包/迁移/播种/守卫），但**无一处把 beliefs 内容注入鱼脑 prompt**；插件只渲染条数」，并保留结论不变 |
| F2 | low | 报告 §4.x/§6 提到「implementer 同命令同语料复跑 → 217/218」，`tests/evidence/` 下无该次产物，属受访转述 | 要么补该次 log 到 `tests/evidence/recall/`，要么在正文标注「未留档的口头复跑，不计入证据」；主结论仍用有据的 216/218 |
| F3 | low | 概览页「7 房间」取自仓库示例 `code/houseviz/plan.json`，但概览卡未打「示例布局」标记（client.js:427 无 isSample 分支）；大平层页有披露，两页口径不一致 | 概览的「房间」卡在 `plan.isSample` 时加徽标或「示例布局」后缀，与大平层页一致 |

## 6. 环境披露（我的复验产生的真实副作用，非交付缺陷）

- F4：配置页「保存并写入鱼脑」实测时，插件按设计同步了 `runtime/fish_runtime/llm_config.json`（`api_base` 仍为 55152 代理、`_lysmor_managed.at` 刷新为本次时间）。语义未变，但该文件处于 git `M` 状态；`.lysmor-bak` 保留原文件。
- F5：`data/state/house-state.json` 在 08:55 由 8007 服务写回（此前 t4 记录为 ENOENT）。这是房屋服务的正常写回，不是插件伪造。
- 我自起的 55190 实例与 bsk 会话已停；端口 55190 已确认 000，未残留进程。

## 7. verdict

**pass**。六页签全部以右侧面板独立页签接入，每页数据均可回溯到真实文件/服务/DB（概览 15 条记忆 + hunger 0.35、生命 8005 126 字段、记忆 sqlite 15 条逐字一致、大平层 8007 实时 + 示例布局明示、画廊真实 0 目录扫描、配置真实读写 + 值域修正回执），空态诚实标注来源；`node --test tests/` 独立复跑 17/17 通过，报告数字与 `tests/evidence/` 原始产物逐条吻合；未发现占位/假数据/未接链路的死 UI，未发现绕过 sidebar-right 契约。F1–F3 为文档口径与 UI 一致性小修，不改变本阶段验收结论。
