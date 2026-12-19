# 外部项目调研清单（2026-12-17，25 个 GitHub 仓库）
> **文档状态：research（调研，非当前规范/非必做需求）** · 主题归口见 [DESIGN-INDEX.md](../../DESIGN-INDEX.md)

> 本文件是 `docs/design-v3-research-driven-2026-12-17.md` §4 的独立索引。每个项目的五字段（链接 / 核心机制 / 可借鉴 / 不可照搬 / 启示）见对应视角文件；汇总与设计增量见主文档。
> 核实级别：`源码` = 读了 raw 源文件；`仓库文档` = 读了仓库内 md/ADR；`README` = 只读 README；`部分` = 只读了部分文件。所有日期为抓取当日（2026-12-17）。

## 01 人格与虚拟角色（6）

| # | 仓库 | 核实 | 一句话价值 |
| --- | --- | --- | --- |
| 01 | https://github.com/joonspk-research/generative_agents | 源码 | 三因子检索有显式权重（relevance 3 > importance 2 > recency 0.5） |
| 02 | https://github.com/a16z-infra/ai-town | 源码 | 反思产物必须带「哪几条记忆支撑」的 id |
| 03 | https://github.com/pixiv/three-vrm | 源码 | 表情冲突用 override 三态 + 乘法抑制 |
| 04 | https://github.com/guansss/pixi-live2d-display | 源码 | 动作优先级 4 档 + 两阶段 reserve（Lysmor 已在用却绕开了） |
| 05 | https://github.com/sotopia-lab/sotopia | 源码 | 可信度拆成自然度/一致性；私密泄露单独计分 |
| 06 | https://github.com/Eas00000n/persona-loop | 源码-文档 | 评测可信度来自密封集与区间，不来自维度数量 |

## 02 记忆与上下文工程（6）

| # | 仓库 | 核实 | 一句话价值 |
| --- | --- | --- | --- |
| 07 | https://github.com/topoteretes/cognee | 源码 | 失败实体打标，下轮只重跑失败项 |
| 08 | https://github.com/basicmachines-co/basic-memory | 源码 | 双时态投影 + 代际栅栏防过期写 |
| 09 | https://github.com/asg017/sqlite-vec | 仓库文档 | vec0 虚表语法与 16/4/16 上限（现在还不需要） |
| 10 | https://github.com/supermemoryai/supermemory | 源码 | 版本链字段 + 两步确认式遗忘 |
| 11 | https://github.com/NevaMind-AI/memU | 设计文档 | 空 body = 显式清空，缺失不等于删除（ADR 0024/0025 为 Proposed） |
| 12 | https://github.com/langchain-ai/langmem | 源码(局部) | 滚动摘要记 summarized_ids，只总结未总结过 |

## 03 实时语音 / 视频交互（8）

| # | 仓库 | 核实 | 一句话价值 |
| --- | --- | --- | --- |
| 13 | https://github.com/pipecat-ai/smart-turn | 源码 | 语义 turn-completion 分类器，补 VAD 的语义缺口 |
| 14 | https://github.com/snakers4/silero-vad | 源码 | VADIterator 的双阈值滞回与 30ms pad |
| 15 | https://github.com/vocodedev/vocode-core | 源码 | 打断敏感度分档 + ≤3 词当 backchannel |
| 16 | https://github.com/TEN-framework/ten-framework | 源码 | 打断是显式事件，但只 flush RTC 不存未听文本 |
| 17 | https://github.com/kyutai-labs/delayed-streams-modeling | 源码 | 延迟是模型参数（0.5s / 2.5s 两种取舍） |
| 18 | https://github.com/hexgrad/kokoro | 源码 | 「流式 API」可能是段级 yield，要实测首音 |
| 19 | https://github.com/DanielSWolf/rhubarb-lip-sync | README | mouthCues 时间线是口型的稳定契约 |
| 20 | https://github.com/Lumonopolis/lipsync-2d | README+部分 | 浏览器内 50Hz viseme 的候选（0 star、未复现） |

## 04 插件宿主与集成（5）

| # | 仓库 | 核实 | 一句话价值 |
| --- | --- | --- | --- |
| 21 | https://github.com/modelcontextprotocol/modelcontextprotocol | 源码+规范 | 版本协商是 MUST，能力是开集 |
| 22 | https://github.com/langgenius/dify-plugin-daemon | 源码 | manifest 写死所需权限，加载前求交集 |
| 23 | https://github.com/n8n-io/n8n | 源码 | skippedChecks 让「没跑的检查」成为一等公民 |
| 24 | https://github.com/AstrBotDevs/AstrBot | 源码 | SpecifierSet 真拒绝加载；拓扑加载序环内不拖垮环外 |
| 25 | https://github.com/nonebot/nonebot2 | 源码 | 多通道支持是声明 + 注册期静默裁剪 |

## 未核实 / 抓取失败（不得当结论使用）

- raw.githubusercontent 直连本机被阻断 → 全部走 GitHub Contents API / gh（默认分支单快照，不读历史）。
- koishi：raw 与 jsdelivr 均 ECONNRESET，未采用。
- TEN 的 `property.json` 抓取为空/部分超时，未使用其默认值。
- memU ADR 0024/0025、Smart Turn/Kokoro/lipsync-2d 的延迟与 benchmark 均为项目自述或 Proposed。
- langmem 长期记忆管理在当前 main 分支未找到实现。

