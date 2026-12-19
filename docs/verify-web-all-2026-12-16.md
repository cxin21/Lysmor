# DSH Web 全功能验证矩阵（2026-12-16 14:02 · 已按 verify-batch22 修正）
> **文档状态：historical（历史证据，非当前规范）** · 当前有效设计见 [DESIGN-INDEX.md](DESIGN-INDEX.md)

> 通道：`dsh web --port <port> --no-open` 打印 `http://127.0.0.1:<port>/?token=…` → `GET /?token=…` 得 **303 + Set-Cookie `dsh-auth-…`（HttpOnly / SameSite=Strict）** → 带 cookie 请求 200；**无 cookie 401**。
> 浏览器：DSH 的浏览器信任栅栏按 `Sec-Fetch-Site` 判——**`cross-site` → 403**，`none`/`same-origin`/`same-site` → 200（batch22 用真 bsk 导航抓头复现并承重）。**这是设计内的跨站防御，不是「浏览器不可用」**：地址栏式（`none`）打开不挡，用户自己的浏览器正常。

## 一、DSH Web 通道（HTTP + cookie，51081 实例实测）

| 功能 | 端点 | 结果 | 证据 |
| --- | --- | --- | --- |
| Web 外壳 | `GET /` | **200**（50577B SPA） | 无 cookie → **401** |
| Lysmor 面板 | `/__lysmor-companion/panel` | **200 `ok:true`** | `bridge.reachable=true, mode=standalone` |
| Studio 8 视图 | `/studio?view=persona｜now｜life｜memory｜home｜gallery｜companion｜system` | **8/8 200 `ok:true`** | 实体数据 3.9–23.7KB；`life` 与 8005 `/api/state` **95 项数值 0 DIFF** |
| 合法 src（6 个） | `data?src=doodles｜live2d｜she｜video｜playalong｜notes` | **6/6 `ok:true`** | notes `total:80` |
| 未知 src | `data?src=diary` | **200 但 `ok:false`（unknown src）** | ⚠️ 该路由**未知 src 也回 200** → **HTTP 状态码不能当成功判据，必须看 `ok`**；日记其实在 `notes` 的 `tag=diary` 里 |
| 会话历史 | `/chat/history` | **200**（`standalone:webchat, 25`） | 指向真实 `standalone_chat.db` |
| 配置 | `/config` | **200（5203B 全量）** | config+meta+fishSync+hostModels+configPath |
| 理智模式 | `/rational?session=…` | **200 `ok:true`** | 状态可读 |
| 视频 JSON（带合法 path） | `/video/json?path=/api/mood` | **200 真数据** | 无 path / 未白名单 → 400（设计内校验，**不是坏**） |
| 媒体 | `/media` | 400 | 需白名单 src；未打合法参数**未验证** |

## 二、鱼脑 9 服务 31 接口（`code/tools/check_features.py`）

**31 checks / 31 PASS / 0 FAIL / 0 DOWN**（batch22 独立复跑一致）。

## 三、DSH 自身功能

| 功能 | 结果 | 证据强度 |
| --- | --- | --- |
| 子代理 | `list_agents` → running=1 / limit=8 + 历史 | 直调 |
| MCP 连接 | **2 条：Idea(enabled) + 高德地图(disabled)** | 直调 |
| 终端 | `terminal_list` → `[]` | 直调 |
| 后台任务 | `job_list` → 有历史任务 | 直调 |
| 定时任务 | `~/.dsh/storages/schedule.json` 有 `kind=at` 任务 | **存储侧证**（`schedule_list` 对子代理返回 `subagent_session`，不能直调） |
| 技能 | 目录 90+ | 会话目录可见 |
| 会话检索 | `session_search` **超时未完成** | — |
| Lysmor 工具 | 注册 **13 个**（alert/doodles/draw/health/memory/persona/proactive/push/rational_mode/screen/send/state/today）；8 个只读直调均真数据 | 直调 |

## 四、环境事实（与 Lysmor 无关，但如实记）

- `dsh web` 启动打印 1 条 warning：`tdb-agemem-dsh` 缺 `dist` 模块（profile `cordis.patch.yml` 引用），**web 仍正常启动**。

## 五、回归

| 项 | 结果 |
| --- | --- |
| Python | **275 OK** |
| 插件 node | **74/74** |
| 9 端口 | LISTENING |
| `llm_config` md5 | `08e7a751…` 与 batch10–21 一致未变 |

## 六、仍未验证（不粉饰）

| 项 | 原因 |
| --- | --- |
| 浏览器点击式 UI 验证 | 扩展发起导航是 `cross-site` → 403；**同源/地址栏打开不挡**，用户自己的浏览器可用 |
| `/media` 合法参数 | 未打合法 src |
| `/chat/send` | 会真给她发消息（她在睡），未获授权 |
| 插件管理 / MCP 写操作 | 需审批 |
| `session_search` | 超时（30s 上限） |