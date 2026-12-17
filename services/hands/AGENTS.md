# services/hands · 她的手参考服务

## Build

- 安装依赖：无 —— 纯 Python 标准库实现，无可安装依赖（build.json `install` 为空）
- 编译/类型检查：未声明（纯 Python，无编译环节）
- 测试：未声明（工程内无测试配置）
- Lint：未声明
- 启动：`py -3 -u server.py --port 8010`（`.harness/build.json` 的 `start`；argparse 默认 `--port 8010`、`--host 127.0.0.1`，仅绑本机回环）
- 启动验证（2026-12-12 实测）：`GET /health` → `{"ok": true}`；`GET /api/state` 返回双手状态；`POST /do` → 501 `reference_only`

## 项目概述

Hub「她 · 此刻」页与视频陪玩侧探测 8010 端口的手部服务，本目录是其最小参考实现。纯 Python 标准库 HTTP 服务（`http.server.ThreadingHTTPServer`），无第三方依赖；入口 `server.py`（121 行单文件）。只提供只读状态接口和一个明确拒绝的 `POST /do` 占位，不含真实键鼠注入、游戏内存读取或反作弊绕过。

## 目录结构

- `server.py` —— 全部服务端代码：argparse 参数、共享 `STATE`、HTTP Handler、内嵌状态页 HTML
- `README.md` —— 接口表与「接入自己的实现」步骤
- `.harness/build.json` —— Harness 构建声明（`start`/`start-port`/`start-timeout`；install/compile/test/lint 均为空）

## 关键约定

1. 共享可变状态必须加锁：`STATE` 由 `threading.Lock`（`LOCK`）保护，读取统一走 `state_payload()`，对手部条目 `dict(h)` 浅拷贝后返回，不外泄内部引用。
2. JSON 响应统一走 `_json()`：`ensure_ascii=False`、UTF-8、显式 `Content-Length`、`Access-Control-Allow-Origin: *`、`Cache-Control: no-store`；错误统一 `{"ok": false, "error": "..."}`（404/501）。
3. `do_OPTIONS` 固定返回 204 并声明 `GET,POST,OPTIONS` / `Content-Type`，浏览器跨域预检依赖它。
4. `POST /do` 是明确拒绝的占位：固定 501 `reference_only`，读取并丢弃请求体；真实输入能力禁止接入本目录（README 红线，需在自有服务实现并自担权限/反作弊责任）。
5. 日志静默：`log_message()` 被覆写为空、启动用裸 `print()`，未使用统一日志封装 —— 与 `.harness/rules/code-standards.md` 第 5 条冲突，待整改。
6. 接口字段保持单词小写/camelCase（`ok`/`hands`/`side`/`state`/`updated`/`running`），新增字段禁 snake_case（全局红线第 1 条）。

## 参考文档

- `services/hands/README.md` —— 接口清单与接入指引
- `docs/REFERENCE-INTEGRATION.md` —— 手部状态、生命状态与激素字段的参考数据约定
- `.harness/rules/code-standards.md` —— 跨子工程编码红线（CR 最低基线）
- `docs/CODE_STANDARDS.md` —— 本子工程未生成（minimal 档），规范以全局红线文件为准
