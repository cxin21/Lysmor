# DSH 侧边栏 Lysmor 页面设计（v0.2 规划）

状态：设计定稿，实现等宿主面板 UI API 探针（dsh-client grep 无 panel/sidebar 注册面；重启后作为 B9 探针项）。

## 页面结构（单列卡片流，自上而下）

| 区块 | 内容 | 数据源 | 交互 |
|---|---|---|---|
| ① 桥接状态卡 | 三态灯（绿/黄/红）+ mode + 主动心跳 + 发现重试按钮 | GET /api/lysmor/health | 点击=重跑发现协议 |
| ② 今日对话 | 今日轮次、她说 N 句、最近一句摘录 | GET /api/lysmor/today-summary | 点击=展开今日全部轮次 |
| ③ 主动消息时间线 | 最近 N 条推送（seq 倒序），标注「来自她」 | GET /api/push（经插件轮询缓存） | 只读 |
| ④ 快捷操作 | 「跟她说句话」（内联输入→POST /api/lysmor/send 流式渲染）、「看她刚画的画」（lysmor_doodles） | /api/lysmor/send | 流式 NDJSON 逐帧渲染 |
| ⑤ 设置 | 通知桥开关、轮询间隔、发现面收紧开关、超时三段调整 | 插件配置域 | 保存即生效 |
| ⑥ 原生面板入口（预留） | 五个观察面板 iframe（INT-009，经 Hub 8009 注 token） | — | Phase 2 |

## 渲染与边界

- 三态灯语义与 T-002/QA-015 一致；离线是合法渲染态（不报错弹窗）。
- 页面只读边界（BR-134）：除④的对话入口与⑤设置外无写操作；不提供记忆写入/生命周期控制。
- 流式渲染复用 send 路由的 NDJSON 直通（E1），帧序 t/img/voice/done 逐帧呈现。
- 轮询 ≥5s（BR-132），页面隐藏时暂停轮询。

## 实现依赖（待重启后探针）

1. 宿主面板 UI 注册 API（候选：dsh.client 注入面 / sidebar slot）——grep dsh-client 无命中，需活体探针。
2. iframe 无 CSP 拦截（B3 已知机制成立，活体终验）。
3. gate token 注入经 Hub（INT-001 备注）。
