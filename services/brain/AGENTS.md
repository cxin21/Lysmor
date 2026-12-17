# AGENTS.md — services/brain（记忆星图）

## Build

- 安装依赖：无需安装（Python 纯标准库实现，无第三方依赖，无 requirements/pip 环节）。
- 编译/类型检查：无（纯 Python 脚本，无编译产物环节）。
- 测试：未配置（无测试框架与用例，需人工补充）。
- Lint：未配置（需人工补充）。
- 启动：`py -3 -u server.py --port 8006`（`.harness/build.json` start 字段；启动超时 300s，成功标志「记忆星图已启动」）。
  - 可选参数：`--token <口令>`（口令门禁）、`--config <path>`、`--host`（默认 127.0.0.1）；未提供口令时每次启动随机生成并打印到 stdout。

## 项目概述

「记忆星图」：把记忆按主题聚类画成星图——点 = 记忆，连线 = 同主题关联。后端为 Python 纯标准库 HTTP 服务（`http.server` 的 ThreadingHTTPServer），入口 `server.py`；前端为原生 Canvas 单页（`static/`，无第三方库）。数据接口 `GET /api/memories`，星图页 `GET /?t=<口令>`。

## 目录结构

- `server.py` — 数据读取、按主题生成连线、HTTP 服务与口令门禁。
- `data/` — 记忆数据：优先 `memories.json`（真实数据，已被 .gitignore 屏蔽），缺失时回退 `memories.example.json` 演示数据。
- `static/` — 星图前端：`index.html` / `app.js`（Canvas 螺旋布局 + 主题着色 + 缩放平移）/ `style.css`。
- `.harness/` — 子工程构建配置（`build.json`）。

## 关键约定

- 数据契约：`{"nodes": [{"id", "summary", "topic", "importance", "t"}]}`；`links` 由服务端按「同主题、按 id 排序相邻连线」自动生成，前端不计算连线；JSON 字段一律 camelCase（全局红线）。
- 口令门禁：`/api/memories` 需 `?t=<口令>` 或请求头 `X-Gate-Token`；静态壳文件公开（浏览器加载资源带不上口令）；`gate_token` 为空时接口不设防（开发模式会打印随机口令）。
- 配置优先级：CLI 参数 > `--config` JSON（读 `gate_token`/`port`）> 代码默认值（port 8006），逻辑集中在 `load_config()`。
- 异常策略：读配置失败打印警告后继续；读数据失败返回 `{"nodes":[],"links":[],"error":...}`，不中断服务。
- 静态文件服务带路径穿越防护（拒绝 `..`、绝对路径、盘符）；新增静态文件仅限 `static/` 下，MIME 白名单在 `do_GET` 中维护。
- 接入自有记忆系统：导出同结构 JSON 覆盖 `data/memories.json` 即可，不改代码；换数据源逻辑集中在 `load_memories()`。
- 待整改（与仓库根 `.harness/rules/code-standards.md` 红线冲突，不得作为推荐写法）：
  - `do_GET` 静态读取用裸 `open(fp, "rb").read()`，文件句柄未显式释放（违反「资源释放」红线，应改 with/finally）。
  - 日志用裸 `print()` 输出（违反「统一日志封装」基线），且 `log_message` 被置空、访问日志全吞。

## 参考文档

- `README.md` — 启动方式、数据格式、接入方法与安全提醒（本子工程唯一说明文档）。
- `.harness/rules/code-standards.md`（仓库根）— 跨子工程编码底线：camelCase、注入防护、资源释放、异常处理、日志规范。
- `docs/CODE_STANDARDS.md` — 本子工程为 minimal 档，本次未生成；如后续补充，在此登记。
