# AGENTS.md — services/house（大平层）

## Build
<!-- 只写从工程文件或实际运行能确认的命令：安装依赖、编译/类型检查、测试、启动。 -->

- 安装依赖：无 — 纯 Python 标准库 + 原生前端，零第三方依赖，无 requirements/package.json（build.json install 为空）。
- 编译/类型检查：无 — 纯标准库，无编译产物环节（build.json compile 为空）。
- 测试：未确认（需人工补充）。
- Lint：未确认（需人工补充）。
- 启动：`py -3 -u server.py --port 8007`（`.harness/build.json` start 字段）；等价写法 `python server.py --port 8007 --token <口令>`。
  - 可选参数：`--port` / `--token` / `--config <path>` / `--host`（默认 127.0.0.1）。
  - 启动成功标志：stdout 打印「大平层已启动」（build.json start-ok）；未传口令时随机生成并打印。
- 接口：`GET /api/house` 返回房间尺寸+家具+居住者状态；`GET /` 提供静态房间页。

## 项目概述

「大平层」是一个可旋转/缩放的等距投影 3D 房间展示骨架：Python 纯标准库 HTTP
服务读取布局并提供只读 API，前端用 Canvas 2D 零依赖渲染。入口 `server.py`；
房间、家具与居住者状态全部来自 `data/plan.json`。

## 目录结构

- `server.py` — 入口：HTTP 服务、口令门禁、`/api/house` 布局接口、静态文件分发。
- `data/plan.json` — 房间/家具布局与居住者状态（坐标单位米；示例数据）。
- `static/` — 前端房间页：`index.html` / `app.js`（Canvas 等距投影逻辑）/`style.css`。
- `.harness/` — 构建配置 `build.json`（start 命令与启动检查）。

## 关键约定

- 零依赖红线：Python 侧只用标准库（http.server/json/argparse/secrets），前端只用
  原生 JS；引入第三方依赖前先确认必要性（README 建议进阶渲染时才换 Three.js）。
- 布局即配置：房间、家具、居住者全在 `data/plan.json`（米制坐标）；服务端每次
  请求重新读取，外部系统可直接改该文件热更新居住者状态，无需重启。
- 门禁模型：`/api/house` 需口令（`?t=` 参数或请求头 `X-Gate-Token`）；静态壳文件
  公开（浏览器加载资源时带不上口令）；无口令时进入开发模式随机生成。
- 异常兜底：配置/布局读取失败不崩溃，回退默认房间或带 error 字段的降级响应。
- 待整改（与根 `.harness/rules/code-standards.md` 红线冲突，非推荐）：
  - 日志裸用 `print` 且访问日志被 `log_message` 静默，违反第 5 条统一日志封装；
  - `static/app.js` 用 `innerHTML` 拼接提示内容（数据目前仅来自本地 plan.json，
    未经清洗也无注释），违反第 2 条注入防护红线。

## 参考文档

- `services/house/README.md` — 本子工程自述（启动方式与设计说明）。
- `.harness/rules/code-standards.md` — 跨子工程全局红线（「待整改」条目出处）。
- `docs/architecture.md`、`docs/ui-design.md` — 大平层在整体架构/界面设计中的定位。
- 框架级 `docs/CODE_STANDARDS.md`：本次未生成（minimal 档），需人工补充。
