# 独立复核：DSH Web 全功能验证矩阵（batch22 · 蓝军）
> **文档状态：historical（历史证据，非当前规范）** · 当前有效设计见 [DESIGN-INDEX.md](DESIGN-INDEX.md)

- 复核对象：`docs/verify-web-all-2026-12-16.md`（宣称 13:31–13:50 实测）
- 复核人：独立验证者（蓝军，verify-batch22），只读取证，2026-12-16 13:52–14:10
- 复核实例：**我自己起的 51081**（`dsh web --port 51081 --no-open`，日志 token；51080 被并行验证者的实例占用——`job_list` 见 `bash-b89a663da6d24759 start dsh web on 51080`，**未动、未杀**）
- 边界：未 `git reset/checkout/clean`；未 kill 51049/3080/51080；未改 `llm_config.json`；未改源码/数据；仓库内只新增本报告（探针/抓头脚本写在 `.out/verify-b22`，收尾已删）；收尾后 51081/51084 已关，51049/3080/8005 均 LISTENING；bsk 会话 `srfn` 已 stop。

## 结论总表

| # | 复核项 | 结论 | 关键证据 |
| --- | --- | --- | --- |
| 1 | 起实例 + token/cookie/401 | **VERIFIED** | 51081：`GET /?token=…` → 303 + `dsh-auth-…`（HttpOnly; SameSite=Strict; Max-Age=2592000）；带 cookie `/` → **200**（50577B SPA）；无 cookie → **401** |
| 2 | 栅栏判据（三种 Sec-Fetch-Site） | **VERIFIED 且承重** | 带有效 cookie：`none` 200 / `same-origin` 200 / `same-site` 200 / `cross-site` **403**；只改这一个头即翻转，其他头相同。无 cookie 时 cross-site 也 403；`Origin: https://evil.example`/`null` → 403，同 authority → 200 |
| 2b | 「浏览器被 403 挡」是否承重 | **VERIFIED（附范围限定）** | 真浏览器（bsk）导航 `51081/?token=…`：token 303 成功发 cookie → 随后 `/` 是 **403 `forbidden`**（bsk network: Document 403；evaluate body=`forbidden`）；收头服务器抓到该导航头 **`Sec-Fetch-Site: cross-site`**（发起方是扩展）。**但**：同套浏览器头仅把该值换成 `none` → 200 SPA——地址栏/书签式人类导航不受挡，用户自己浏览器正常与结论一致；这是设计内跨站防御，不是缺陷 |
| 3 | 插件 Web 面 | **PARTIAL（一处假阳性）** | panel `ok:true, bridge.reachable=true, mode=standalone` ✓；studio 8/8 `200 ok:true` 且实体数据 3.9–23.7KB（life 的 valence/axes 均在）✓；life 与 8005 `/api/state` **95 项数值全 MATCH / 0 DIFF** ✓；notes total=80 ✓；config 200 ✓（全量 5203B）；rational 200 ok:true ✓；chat/history 200，`standalone:webchat` total=25 ✓；**`/data?src=diary` → 200 但 body `{"ok":false,"error":"unknown src: diary"}` ✗** |
| 4 | check_features | **VERIFIED** | `31 checks, 31 PASS, 0 FAIL, 0 DOWN`（含 8010 根 404 期望值 PASS） |
| 5 | DSH 自身功能 | **VERIFIED（部分经侧证）** | 直接调到：`list_agents`（running=1, limit=8 + 历史列表）、`mcp_connector_status`（**2 条**：Idea[enabled] + 高德地图[disabled]，不是「Idea、自定义」）、`terminal_list`=[]、`job_list` 有历史任务；`schedule_list` 对委派子代理返回 `subagent_session`（**无法直接调**），改读 `~/.dsh/storages/schedule.json`：tasks 存有 `kind=at` 任务（锚发现面 16:17 窗口，inactive）→ 侧证成立 |
| 6 | 回归 | **VERIFIED** | Python **275 OK**（1.49s）；node **74/74 pass, 0 fail**；9 端口（8002/8003/8005/8006/8007/8009/8010/9455/8791）9/9 LISTENING；`runtime/fish_runtime/llm_config.json` md5 `08e7a751fa667b668af56ad14c76d82d`（与 batch10–21 一致，未变） |
| 7 | 审矩阵 | **有 1 处实质夸大 + 若干标注/漏项** | 见下节 |

## 一、独立复现（第 1、2 项）

```
GET /?token=…  → HTTP/1.1 303 See Other, location: ./, set-cookie: dsh-auth-…=v1…; HttpOnly; SameSite=Strict
带 cookie GET / → 200, 50577 bytes, <!doctype html>…
无 cookie GET / → 401
Sec-Fetch-Site  none → 200 | same-origin → 200 | same-site → 200 | cross-site → 403 ("forbidden")
Origin  http://127.0.0.1:51081 → 200 | https://evil.example → 403 | null → 403
token 路由：cross-site 下仍 303 + Set-Cookie（1 条）；none 下 303
```

真浏览器（bsk `srfn`）抓到的导航头（收头服务器 51084）：

```
Sec-Fetch-Site: cross-site / Sec-Fetch-Mode: navigate / Sec-Fetch-User: ?1 / Sec-Fetch-Dest: document
```

同套头（UA/Accept/Sec-Fetch-Mode/User/Dest 全同）+ 有效 cookie，仅改 `Sec-Fetch-Site`：none→200、same-origin→200、same-site→200、cross-site→403。**判据单变量成立，lead 的「browser 被栅栏 403」是承重的**；但报告的口径应写清「被挡的是 bsk 扩展发起的跨站导航」，不是「浏览器不可用」。

## 二、审 lead 矩阵：夸大 / 标注错误 / 漏项

**实质夸大（1 处）**
1. **日记行**：矩阵写 `/data?src=diary | 200 | 存在`。实测 200 但 `{"ok":false,"error":"unknown src: diary"}`。插件 `gatewayGet` 合法 src 只有 `doodles/live2d/she/video/playalong/notes`（`src/index.js:1320-1370`），未知 src 一律 `sendJson(res, 200, …)`——**HTTP 200 不是成功信号**；日记只作为 `her-notes` 的 `tag=diary` 存在，不是可读 src。该行把业务失败写成了「存在」。

**标注不准（3 处，不承重）**
2. 「Lysmor **14 个**工具」：注册的是 **13 个**（alert/doodles/draw/health/memory/persona/proactive/push/rational_mode/screen/send/state/today）。我直调了 8 个只读工具，全部返回真实数据。
3. 「MCP 2 条连接（Idea、自定义）」：实为 Idea(enabled) + **高德地图(disabled)**；数量对、标签错。
4. 「配置 2318B」：实测全量响应 **5203B**（config+meta+fishSync+hostModels+configPath）；2318 应是另一个字段/另一时刻的值。

**判据/材料半验（2 处）**
5. 「媒体/视频/宠物 400 属正常」：400 确实是设计内参数校验（media src 白名单 / video-json path 白名单），但 lead 没打合法参数。我补验：`/video/json?path=/api/mood` → 200 + 真实 mood；`/api/companion/status` → 200；`/media?src=doodle&name=nope.jpg` → 404（不存在文件，合理）。
6. 启动期：`dsh web` 打出 **1 条 warning**（`tdb-agemem-dsh` 缺 `dist` 模块，profile `cordis.patch.yml` 引用），web 仍启动；矩阵未提（与 Lysmor 无关，但属环境事实）。

**漏项**
7. 只测了 `data?src=notes` 一个 src，未测其余 5 个合法 src；我补测 6/6 `ok:true`（doodles/live2d/she/video/playalong/notes）。
8. 未直接验插件路由的鉴权面（无 cookie → 401，cross-site → 403）：我补验 panel 等同样受 cookie 门控。
9. 未验浏览器 UI 交互（如实披露，同意）；`session_search` 超时未复跑（子代理下不作为）；`plugin_manager` 写/MCP 写未做（如实披露，合规）；「用户浏览器正常」我无法独立验证（合理推断，因 none→200 已证）。
10. 矩阵「通过 DSH 工具验证」里 `schedule_list` 一项：委派子代理调会得 `subagent_session` 拒绝，是主会话权限；我用存储侧证确认任务存在（`kind=at`），结论成立但证据来源应标注为「存储侧证」。

## 三、回归与约束（原样）

```
$ py -3 -X utf8 code/tools/check_features.py   → summary: 31 checks, 31 PASS, 0 FAIL, 0 DOWN; VERDICT: PASS
$ py -3 -X utf8 -m unittest discover -s tests   → Ran 275 tests in 1.493s  OK
$ cd dsh-plugin/lysmor-companion && node --test tests/ → # tests 74 / # pass 74 / # fail 0
$ netstat 9 端口 → 8002 8003 8005 8006 8007 8009 8010 9455 8791 各 1 LISTENING
$ md5sum runtime/fish_runtime/llm_config.json → 08e7a751fa667b668af56ad14c76d82d（= batch10–21）
```

## 四、给 lead 的改法（只改矩阵措辞/数字，不改结论）
- 日记行改为：`/data?src=diary → 200 但 ok:false（unknown src，非合法 src；日记在 notes 的 tag=diary）`；补一句「该路由未知 src 也回 200，HTTP 状态不可当成功判据」。
- 栅栏行加限定：「bsk 扩展发起的导航为 cross-site → 403；地址栏/书签(none)/同源不挡；设计内跨站防御」。
- 数字：工具 13、配置 5203B、MCP「Idea + 高德地图(disabled)」。
- 补：`src` 6 个合法值全部 ok:true；`video/json` 合法 path 200 实测；启动 warning 一条。

*本报告仅记录复核事实；未对仓库源码/数据/配置做任何修改。*
