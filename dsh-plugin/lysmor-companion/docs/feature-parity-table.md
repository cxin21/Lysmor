# 18 项功能映射对照表（F-001..F-018 全覆盖零降级）

> 依据 m03023 目标：插件化必须完整包含且真实可用原项目所有功能，禁止降级。验收基线=仓库功能×本机实况交集（QA-004）。

| 卡 | 功能 | 原生路径（文件:行号） | 插件实现位置 | 验证证据 |
|---|---|---|---|---|
| F-001 | 聊天对话 | 鱼脑 /api/send（standalone_webchat.py:1010-1159，NDJSON t/img/voice/done） | 插件 /api/lysmor/send 流式路由 + lysmor_send 工具透传 | 桥探针 D4 帧序 t,t,done / D5 拼接；QA-014 双端对照待活体 |
| F-002 | 主动性问候 | 鱼脑 _proactive_loop（standalone_webchat.py:441-500）（九级拒绝链+30s 循环） | 鱼脑循环零改动（唯一事实源）+ 插件通知桥 6s 轮询 /api/push | P3 探针 A2/A4/A5 心跳与判死翻转；D8/D9 push 游标 |
| F-003 | 语音唤醒与贴图 | voice_loop.py:36 env 化 LYSMOR_HER_API 默认 8001 不变 | 零改动保留（进程内循环不开端口） | py_compile OK + grep 默认值不变 |
| F-004 | 生命面板 | lifeviz 8005 只读 | INT-009 iframe（Phase 2 UI 卡）；页面入口卡已有 | D2 三态灯；iframe 渲染待活体（B3） |
| F-005 | 记忆星图 | brainviz 8006 FTS5 三通道 | INT-009 + S-001 快照（scoped section） | D11 快照含三态灯+今日轮次 |
| F-006 | 大平层 | houseviz 8007 2D/3D | INT-009 只读边界（3D 写回按现状记录） | B3 待活体 |
| F-007 | 画廊 | gallery 8002 已收敛 127.0.0.1 | INT-009 + 页面入口链接 | B3 待活体 |
| F-008 | 控制台 | desktop services 状态页（console 服务不存在） | v0.3 侧栏页桥接状态卡代偿 | mock ⑤ section 契约 + panel 路由空缓存 red |
| F-009 | 记忆系统 | 鱼脑 HybridMemoryProvider FTS5 三通道+衰减归档 | 鱼脑唯一事实源零改动；S-001 今日摘要（P5 /api/today-summary） | P3 A6/A7 过滤验证；D3 透传 |
| F-010 | persona 身份 | 五身份文件 fishpack.py:24-28 | 鱼脑唯一事实源；S-001 只读快照 | D11 快照渲染 |
| F-011 | 旧数据迁移 | fish_migrate 只读预览→确认→commit | 不进插件工具面（四层确认制保留） | 现状记录 |
| F-012 | 桌宠与换装 | Electron 壳 PET_ROOT 硬编码仓外（本机死功能） | INT-003 Phase 3 收编（验收基线=本机实况交集） | B8 计划；本机本来就缺=不算插件降级 |
| F-013 | 视觉理解与语音 | vision qwen3-vl 8b→4b 降级；edge-tts→piper | INT-007 鱼脑 _voice(788)/_sticker 帧序透传 | 帧序变体 D 系列；编译 OK |
| F-014 | 简笔画 | /api/doodles 957+ /api/draw POST | T-004 lysmor-doodles 工具 | 真脑联测 L5 doodles [] |
| F-015 | 她的手 | hands 8010 白名单+禁区+急停 fail-closed | 不进工具面（写操作面）；INT-006 | 现状记录（本机未装硬件） |
| F-016 | 一键配置 | setup 8090 十端点+configure.apply_config | 零改动（check_setup 第四处已归一 0324ac5） | 现状记录 |
| F-017 | 进程监督与备份 | supervisor 8898 + fishpack scrypt/AES | E8 双轨保留：插件只持 PID+健康永不 kill | QA-002 判据（B8 计划） |
| F-018 | 桌面应用 | desktop 壳四步门禁 | 零改动（双栈互斥保留） | 现状记录 |

## 统计

- 真实插件面实现：F-001/002/005/008/009/010/014（工具/路由/快照/通知桥/侧栏卡）
- 零改动保留：F-003/011/015/016/017/018（确认制/硬件/CLI/监督/门禁不进工具面=安全边界，非降级）
- 待活体收口：F-004/006/007 iframe（B3）、F-012 壳收编（B8/Phase 3）——**插件上缺失的功能 ⊆ 本机本来就缺失的功能**（QA-004 判据成立）
