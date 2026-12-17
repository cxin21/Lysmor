# AGENTS.md — services/gallery

## Build

- 安装/编译：无（纯 Python 标准库，零第三方依赖；`.harness/build.json` 的 install/compile/test/lint 字段均为空）。
- 测试 / lint：未声明（需人工补充）。
- 启动：`py -3 -u server.py --port 8002`（`.harness/build.json` 的 `start`；默认 `--host 127.0.0.1`，另有 `--token` / `--config` / `--host` 参数）。
  - 未传 `--token` 时自动生成随机口令并打印到控制台（开发模式）；`--config <json>` 可读取其中 `gate_token` / `port`。
  - 验证：`curl "http://127.0.0.1:8002/api/works" -H "X-Gate-Token: <口令>"` 返回清单 JSON；页面入口 `http://127.0.0.1:8002/?t=<口令>`。

## 项目概述

作品画廊：陈列角色产出的画作（网格 + 详情弹层）。后端为纯 Python 标准库的单文件 HTTP 服务 `server.py`（无框架、无第三方依赖），前端为 `static/` 下原生 HTML/CSS/JS，无构建步骤。默认端口 8002；数据 = `data/index.json` 作品清单 + `media/` 媒体文件。

## 目录结构

| 路径 | 职责 |
|---|---|
| `server.py` | 唯一入口：HTTP 服务（`/api/works` 清单、`/media/*` 媒体、静态页、口令门禁） |
| `static/` | 画廊前端（index.html / app.js / style.css，原生无打包） |
| `data/index.json` | 作品清单数据（`works` 数组） |
| `media/` | 图片/视频文件；服务端只允许访问此目录（防目录穿越） |
| `.harness/build.json` | Harness 启动配置（start = 端口 8002） |
| `.codegraph/` | 本机代码索引缓存，不入库 |

## 关键约定

1. **零依赖**：只用 Python 标准库（`http.server` / `ThreadingHTTPServer`）与原生前端三件套；不引入 pip 包、前端框架或打包工具。
2. **路径安全**：文件路由必须白名单式校验——媒体走 `_safe_media()`（拒 `..` 与路径分隔符，`realpath` 前缀必须落在 `media/` 内），静态文件拒 `..`、绝对路径、盘符；新增路由沿用同等校验。
3. **门禁范围**：仅 `/api/works` 校验口令（URL `?t=` 或请求头 `X-Gate-Token`）；`static/` 与 `media/` 刻意公开——`<img>/<script>/<link>` 请求带不上口令（源码有注释）；修改认证逻辑不得把门禁扩大到静态与媒体。
4. **数据契约**：`works[]` 字段为 `id / title / note / t / image`；`t` 为日期字符串，服务端按 `t` 倒序陈列；`process` 字段预留（过程视频，未实现）。
5. **编码**：JSON 输出一律 `ensure_ascii=False` + UTF-8；启动时 stdout 强制 UTF-8（Windows 控制台兼容）。

### 待整改（对照 `../../.harness/rules/code-standards.md` 红线，勿当作范本）

- [红线 2·注入防护] `static/app.js` 以 `innerHTML` 拼接数据字段渲染卡片（L19、L21、L27）→ 改 `createElement` / `textContent`。
- [红线 3·资源释放] `server.py` do_GET 内 `open(fp, "rb").read()` 未显式释放句柄（L112、L132）→ 改 `with open(...)`。
- [红线 4·异常处理] `server.py` `load_works()` 把 `str(exc)[:80]` 原样返回 API 调用方（L59），异常文本可能含文件路径 → 返回固定文案。
- [红线 5·日志] `server.py` 裸 `print` 充当日志且 `log_message` 被置空（无访问日志）→ 改用标准库 `logging` 封装。

## 参考文档

- `README.md`（本目录）：启动示例、数据格式、接入自有画画系统的步骤。
- `../../.harness/rules/code-standards.md`：跨子工程红线，CR 最低基线。
- `../../.harness/rules/engineering.md`：全局工程约定。
- `docs/CODE_STANDARDS.md`：本子工程细化规范，本次未生成（minimal 档）；生成后应登记于此。
