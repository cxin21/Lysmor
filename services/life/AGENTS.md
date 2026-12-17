# services/life — AGENTS.md

## Build

- 安装依赖：无（纯 Python 标准库，无第三方依赖，无可安装环节）
- 编译/类型检查：无
- 测试 / Lint：未声明（`.harness/build.json` 对应字段为空，需人工补充）
- 启动：`py -3 -u server.py --port 8005`（`.harness/build.json` 的 start 字段；启动成功标志为输出「生命面板已启动」，监听 8005）
- 常用参数：`--token <口令>`（缺省自动生成开发口令并打印）、`--demo`（时间加快 60 倍，演示用）、`--config <json路径>`、`--host`（默认 127.0.0.1）

## 项目概述

生命面板：六项生理/情绪状态（精力/饥饿/口渴/困意/情绪/压力）按「基线 + 半衰期回稳 + 漂移 + 扰动」模型随时间自行演化；HTTP 面只读展示，无任何改写入口。纯 Python 标准库实现，入口 `server.py`（ThreadingHTTPServer + 后台演化线程）；前端为 `static/` 下原生 JS + canvas 面板，无前端框架、无构建步骤。

## 目录结构

- `server.py` — 状态引擎 `LifeModel` + HTTP 服务（`GET /api/state`、`GET /api/trend`、静态面板，数据接口挂口令门禁）
- `static/` — 面板前端：`index.html` / `style.css` / `app.js`（原生 JS，无框架）
- `state.json` — 状态落盘文件，运行时自动生成，勿手工编辑
- `.harness/build.json` — 构建元数据（start 命令、启动端口、启动超时）

## 关键约定

1. **HTTP 面永远只读**：只提供 `GET /api/state`、`GET /api/trend`；真实事件（吃饭/喝水/睡觉等）由外部系统通过内部接口 `MODEL.change(key, delta, reason)` 注入，禁止新增改写端点。
2. **状态定义集中在 `VITALS` 表**（server.py）：每项 = (中文名, 基线, 半衰期小时, 每小时漂移, 说明)；新增状态只需加一行；所有取值经 `clamp()` 约束在 [0,1]。
3. **持久化与线程**：`state.json` 用临时文件 + `os.replace` 原子写；趋势每 10s 采样、上限 240 点、每 60s 落盘；演化线程每 2s tick 一次，共享状态由 `threading.Lock` 保护。
4. **口令门禁**：API 端点校验 `?t=<口令>` 或 `X-Gate-Token` 请求头；静态壳文件公开（浏览器加载静态资源带不上口令）。
5. **待整改**（现有写法与仓库根 `.harness/rules/code-standards.md` 红线冲突，不得作为惯例沿用）：`LifeModel._load()` 空 catch 吞异常（红线 4）；服务端日志用裸 `print()`（红线 5）；`static/app.js` 直接 `innerHTML` 拼接（红线 2）；接口/落盘字段 `sleep_pressure` 为 snake_case（红线 1）。

## 参考文档

- `README.md` — 本子工程启动方式、设计说明与文件职责
- `docs/CODE_STANDARDS.md` — 本次未生成（minimal 档）；全局编码底线见仓库根 `.harness/rules/code-standards.md`
