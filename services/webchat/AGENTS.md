# AGENTS.md — services/webchat（网页聊天）

## Build

- 安装依赖：无（纯 Python 标准库，无 requirements/pip 包）。
- 编译/类型检查：无（无可编译产物与类型检查配置）。
- 测试：未确认（需人工补充）。
- Lint：未确认（需人工补充）。
- 启动：`py -3 -u server.py --port 8001`（与 `.harness/build.json` 的 `start` 一致；
  等价写法 `python server.py --port 8001 [--token 口令]`）。可选参数：
  `--token`（口令，缺省自动生成并打印）、`--config`（JSON 配置文件）、`--host`（默认 127.0.0.1）。
- 验证服务起来：浏览器打开 `http://127.0.0.1:<port>/?t=<口令>`，
  或 `curl -H "X-Gate-Token: <口令>" http://127.0.0.1:<port>/api/history`。

## 项目概述

不依赖 IM 平台的最小网页聊天通道骨架：Python 标准库 HTTP 服务（无第三方依赖），
前端为 `static/` 下的原生 HTML/CSS/JS 单页。入口 `server.py`，回复逻辑集中在
`reply(text)` 占位函数（当前为 echo），聊天历史仅存内存，重启即清。

## 目录结构

- `server.py` — HTTP 服务端：口令门禁、`POST /api/chat`、`GET /api/history`、静态文件分发。
- `static/` — 聊天页前端：`index.html`（页面）、`style.css`（样式）、`app.js`（交互）。
- `.harness/build.json` — 构建元数据：start/install/test/lint 命令与启动探针（`start-ok`、`start-port`）。

## 关键约定

- **口令门禁**：未设口令（`gate_token` 为空）= 开发模式全放行并自动生成口令；
  页面用 URL 参数 `?t=<口令>`，API 用请求头 `X-Gate-Token`。改认证逻辑时两条路径都要覆盖。
- **LLM 接入插头**：外部大脑只通过 `server.py` 的 `reply(text)` 接入，默认占位为 echo；
  不要把 LLM 调用散落到 Handler 或前端。
- **内存态历史**：消息存全局 `HISTORY`（上限 `MAX_HISTORY = 200`），`/api/history` 只返回最近 50 条；
  不落盘是刻意设计，接入记忆系统而非改成本地持久化。
- **请求体校验**：`/api/chat` 要求非空 `text`、长度 ≤ 4000 字符，返回 JSON `{"reply": ...}`；
  错误统一为 JSON `{"error": ...}` 且不暴露内部细节，新增接口沿用该形态。
- **静态文件白名单**：仅分发 `static/` 下、后缀在 `MIME` 表内的文件，路径含 `..` 一律 404；
  新增静态资源类型需先扩 `MIME`。
- **日志**：`Handler.log_message` 被置空（刻意静默）；关键信息用 `print` 到 stdout，
  启动时 `reconfigure(encoding="utf-8")` 保证 Windows 控制台不乱码。**待整改**：按
  `.harness/rules/code-standards.md` 第 5 条应统一日志封装，`print` 裸写与静默 `log_message`
  不满足"捕获后至少记录日志"（第 4 条）的基线。

## 参考文档

- `docs/CODE_STANDARDS.md`：本次未生成（minimal 档，如需请人工补充）。
- `services/webchat/README.md`：启动方式、接入 LLM 的三种方式、安全提醒（口令门禁边界、HTTPS）。
- `SECURITY.md`（仓库根目录）：对外网/局域网开放前的防火墙与口令检查清单。
- `.harness/rules/code-standards.md`（仓库根目录）：跨子工程编码底线（接口 camelCase、注入防护、
  资源释放、异常、日志等）。
