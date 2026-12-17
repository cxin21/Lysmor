# t3 验收证据：右侧面板页签 + 概览/配置真数据

实测靶机：`dsh web --port 50061`（本机自起第二实例，跑的是当前 lib/ 构建；50060 启动于 14:57 仍在跑旧代码，需重启才生效）
浏览器：bsk session `ayiu`，viewport 1155×759（截图 2080×1366，DPR 1.8）

## 1. 右侧面板注册成功（工作台在右栏，不替换主区）

- 截图：`t3-01-right-pane-overview.png`（首次打开）、`t3-02-six-tabs-right-pane.png`（六页签并列 + 溢出）、`t3-06-overview-final.png`、`t3-07-after-reload.png`（整页 reload 后重新进入会话，右栏自动恢复且默认「概览」）
- DOM 证据 `t3-dom-right-pane.json`：
  - 页签主体祖先链：`div.lysmor-wb-body → div.lysmor-wb → div → div.acoR2W_tabBody → div._tabHostBody_123xe_183._paneBody_123xe_610 → section._tabHost_123xe_164._pane_123xe_211 → div._tabCell_123xe_144 → div._tabLayout_123xe_136 → div._surface_123xe_127 → div.acoR2W_panelBody → div.acoR2W_panel`
  - `paneRect = {x:680, w:476, h:759}`，viewport 宽 1155 → 右半区
  - `[role=tab]` 8 个：对话、轨迹、配置、生命、记忆、大平层、画廊、概览（Lysmor 六页签与宿主页签并列；只有激活页签挂载，其余 _tabCell 宽 0）
  - `document.querySelectorAll('main').length = 0`（页签主体用 role=region，不抢 main 地标）
- 主区仍可见 `t3-dom-main-area.json`：
  - `.mP3x-q_mainPanel` rect `{x:280, w:400}`，innerText 21390 字符（会话正文）
  - 输入框 rect `{x:296, w:357}`，`inMainArea: true`
  - 主区右边界 680 = 右栏左边界 → 两者并列不重叠

## 2. 概览页真数据

来源 `GET http://127.0.0.1:50061/__lysmor-companion/workbench`（HTTP 200，7892B，`t3-workbench-overview.json`）与界面逐项对齐（`t3-overview-pane.txt`）：

| 界面项 | 界面值 | 路由/文件实测 |
| --- | --- | --- |
| 三态灯 | 运行正常 / 栈在线，主动性心跳活着 · 阈值 90 秒 | bridge.triState=green, reachable=true, proactive.live=true(threshold 90s) |
| 今日对话轮次 | 15（2026-12-14） | today.turns=15, user 9 / assistant 6 |
| 主动消息 | 0（暂无） | push.length=0 |
| 本会话理智模式 | 未绑定（关） | session-state 无绑定 |
| 房间 | 7（状态未写回） | house.rooms=7, plan.isSample=true, house.state.exists=false |
| 画作 | —（画廊目录尚未生成） | gallery.items=0, candidates=3 全不存在 |
| 长期记忆库 | —（聊天库 12.0 KB） | memory.chatDb.size=12288, memory.db.exists=false |
| 她此刻 | hunger 0.35 / dopamine 0.50 / oxytocin 0.45 | life.kind=endpoint, source=http://127.0.0.1:8005/api/state |

## 3. 配置页 provider/model + 保存写鱼脑

- 截图：`t3-03-config-pane.png`、`t3-04-config-saved.png`
- `GET /__lysmor-companion/config`（200，5384B，`t3-config-get.json`）：configPath=`C:\\Users\\Administrator\\.dsh\\lysmor-companion\\config.json`；hostModels 4 个 provider：deepseek-official(0)、deepseek-account(0)、scm(1: scm-flash)、tdb(0)；当前 model.provider=scm、model=scm-flash
- 界面控件：provider select=scm、model select=scm-flash（选项来自宿主 llm.listProviders/listModels）
- 保存实测（原生 setter 改值 → 点「保存并写入鱼脑」）：
  - 插件配置 `~/.dsh/lysmor-companion/config.json`：model.maxTokens 320→384、model.timeoutMs 120000→180000（`t3-plugin-config.after.json` 快照）
  - 鱼脑 `D:/DSH-PLUGIN/Lysmor/runtime/fish_runtime/llm_config.json`：`provider[0].timeout` 120→180、`provider_sources[0].api_base` 端口 50060→50061、`_lysmor_managed.at` 07:41:08Z→07:45:12Z（完整 diff：`t3-llm_config.diff`，after 快照 `t3-llm_config.after.json`）
  - 取证后已把 llm_config.json 还原为保存前基线（api_base 回到 50060），避免把鱼脑指向临时端口；diff 证据文件保留
  - 说明：鱼脑 llm_config.json 的 schema 只有 default_provider/provider(model,timeout)/provider_sources(api_base,key,enable)，没有 max_tokens（fish 读 env FISH_LLM_MAX_TOKENS，见 lifekernel/standalone_webchat.py:230/271），故 maxTokens 只落在插件 config.json、由代理调用时使用

## 4. LLM 代理返回真实回复

```
curl -s -m 90 -X POST http://127.0.0.1:50061/__lysmor-companion/llm/v1/chat/completions \
  -H 'content-type: application/json' \
  -d '{"model":"scm-flash","stream":false,"messages":[{"role":"user","content":"只回三个字：我在这"}],"max_tokens":64}'
```
响应（HTTP 200，192B）：
```json
{"id":"chatcmpl-lysmor","object":"chat.completion","created":1797234301,"model":"scm-flash","choices":[{"index":0,"message":{"role":"assistant","content":"我在这"},"finish_reason":"stop"}]}
```

## 5. 构建与语法

```
$ cd dsh-plugin/lysmor-companion && node build.mjs
built lib/                                   # exit 0
$ node --check lib/client.js                 # exit 0
$ node --check lib/index.js                  # exit 0
```

## 阻塞点 / 未完成

1. **50060 仍是旧代码**：PID 63732 启动于 14:57，早于本轮改动；需重启 `dsh web --port 50060` 才能让靶机生效。本轮所有实测在 50061（同二进制 + 当前 lib/）。
2. 生命页数据源是 8005 端点（真值），文件回落路径仍未命中任何候选；8006(brain)/8007(house)/8009(hub) 未启动，记忆/大平层/画廊仍为诚实空态。
3. /api/draw 500 属鱼脑路径分裂（code/art/make_art.py 存在、runtime/fish_runtime/art/ 不存在），按约定本阶段不改。
