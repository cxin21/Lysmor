# 自审：通话分支设计 v4（先对照原话与最新约束，再机制/改动/冲突）
> **文档状态：review（审查/验收记录，非规范）** · 主题归口与最终状态见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)

> 被审文档：`docs/research/2026-12-18-visible-call-branches-design.md`（v4）
> 日期：2026-12-18；基线 `aa86bd8`；DSH `0.3.0-rc.3`。自审顺序：**原话逐句对照 → 最新追问与硬约束 → DSH 机制证据 → 改动点/冲突/最小验证**。
> 说明：本轮设计自审只读源码/文档 + 静态核对，尚未完成代码实现与真实宿主运行时探针；运行时结论标「待验证」。

## 1. 先逐句对照用户原话

原话：

> 音/视频通话的时候，他需要就是先根据当前的会话，然后切出来一个这个临时会话分支（类似或dsh其他机制能继承上下文的），然后在里面判断就是需不需要回应啊（不能仅凭声纹判断，因为可能有会议记录的场景），或者是需要插入会话什么的这种逻辑，然后任务完成回复我的时候也是一个这个会话分支分析应该怎么语音回复我而不是直接完整读出来给我

| 原话/最新约束 | v4 落点 | 判定 | 发现/偏差 |
| --- | --- | --- | --- |
| 音/视频通话的时候 | R1、§3.4、config | 符合 | 只在 `voice`/`video` 模式启用；普通文字会话不建分支。视频沿用同一语音管线，实现时以 voiceMode==='video' 同样激活 |
| 先根据当前会话切临时分支，继承上下文 | R2、§5 fork seed、C2 | **部分符合（官方限制）** | DSH 官方 `fork` 子代理只继承父 W **最近完成 turn 的 seed**，不含当前进行中 turn。v4 用官方 fork + 首条任务消息附当前状态 brief（turn/phase/toolRunning/digest）；不复制 dsh-btw 的自定义 context-inclusive provider 去塞进行中原文。若阿澈要「进行中原文也进分支种子」，需另立方案；当前设计不声称已包含 |
| 临时会话/类似子代理会话 | R6/R8、§1、§5 | 符合用户新方向，但可见面变化需明确 | 采用 DSH 本地子代理子会话：**不是**普通工作区/侧栏会话，普通 sidebar 不列子代理；在 Session 面板 **Subagents 区、面包屑切换、子会话页**可见可打开；旧分支保留在 catalog/持久历史。用户这次明确问能否做成类似子代理会话，v4 已切换；若用户仍要求普通侧栏可见，则与子代理载体冲突，需退回 v3 普通 fork 方案 |
| 在里面判断需不需要回应 | R3、§3.2、§3.4A | 部分符合 | 语义灰区由 Listener 子代理分支判断；确定性规则（声纹/回声/唤醒/停止/backchannel）留插件毫秒级，不写进分支历史（沿用 v3 推荐 A）。原话字面「所有判断都在分支里」并未按字面全部搬进；规则结果显示在插件状态/日志，不伪造模型判断 |
| 不能仅凭声纹判断，可能会议记录 | R3、§3.4C、C4、C14 | 符合方向，Meeting 记录分支已在 §7 后补实现 | Listener prompt 含会议策略：meetingMode 默认只记不答，唤醒/称呼/直接提问才 respond；声纹只是参考证据，voiceprint-other 不早停语义判定。Meeting 分支把进入 Listener 的语音逐段压缩为本地笔记（`STATE_DIR/meeting-notes.jsonl`，只读 notes 接口）；不写 W 记忆、不做说话人分离/录音文件保存/会议总结。真实宿主与实时性仍未实测 |
| 判断是否需要插入会话 | R4、§3.2、§3.4A、C5 | 符合（带工具安全边界） | Listener 只输出建议，插件 schema/一致性/freshness 校验后映射现有 admission；分支不直接 steer/cancel/inject。沿用先前决定：owner 工作相关且无工具运行/生成中 → cancelThenFollowup；工具运行中 → steer 下一步；stop → cancel；不默认强杀工具；`/voice/interrupt` 停播与任务打断分开 |
| 任务完成由分支分析怎么语音回复，不完整读出 | R5、§3.3、§3.4B | 符合设计 | Speaker 子代理读取 W canonical 结果产 SpeechPlan；TTS 只收口语稿，W 原文仍完整显示与写回；失败短模板/静音，不退回读全文。**注意**：Speaker 分支必须在 W turn/end 完成之后创建，否则官方 fork seed 到不了本轮结果；短回复也走 Speaker（先前推荐）；Speaker 写回只读派生不得污染 rememberedText |
| 分支要可见，不隐藏 | R6、§5 | 部分符合「可见」但载体改为子代理 UI | 原生子代理不在普通 sidebar/搜索；在 Subagents 面板/面包屑/子会话页可见。用户最新主动提出类似子代理会话，视为接受该可见面；如果其实要求普通侧栏可见，这是重大偏差需改回 |
| 原会话有更新必须新拉分支 | R7、§4、§3.2/3.3 | 符合（硬规则） | `baseSeq = W.session.seq`；发送前/返回后比较，任一增加即旧分支冻结、不再发请求；下一次从最新 W `startActivation` 新建；旧分支保留可见不删；返回 stale 不应用，最多重试一次；Talk 也适用 |
| 不自动删除旧分支、可接受版本增长、旧分支不是主工作区边会话 | R8、§4、§6.1 | 符合 | 不调用删除/归档；自然结算释放 live handle 但保留 session/catalog；旧分支留在 Subagents 目录；超时只 interrupt；无自动清理/retention。代价是 Subagents 历史/存储/重复 seed 越来越多，用户已接受 |
| 复用同一分支 vs 从原会话新建 | R9、§4 | 符合 | 同 W 版本+同角色+同范围+健康才复用同一 childId（`sendMessage` 冷恢复）；新通话/角色变化/分支坏/W 更新 → 从 W 新建；永远从 W 创建，不从分支再 fork |
| 干净规范实现 | R10、§5、§6 | 基本符合，需实现时严格守 | 使用公开 `ctx.subagents`；不手拼 seed/未知事件；不复用 dsh-btw 隐藏 subagent 作本体；single-brain 白名单必须同步更新；不 import 私有模块；分支事件与 W 管线隔离 |

## 2. DSH 机制核对（证据）

已核对（读取安装包 `@deepseek-ai/dsh* 0.3.0-rc.3` 源码/README 与 `dsh-btw` 1.4.10）：

- `@deepseek-ai/dsh-base` 的 `package.json`/`cordis.patch.yml` 显示默认依赖/组合包含 `dsh-subagent`、`dsh-subagent-fork-in-process`、`dsh-subagent-spawn-in-process`；当前会话工具面也暴露 `subagent`/`subagent_fork`/`send_message`/`list_agents`（[事实]）。
- `dsh-subagent` README/源码：`ctx.subagents.startActivation({provider,label,name?,childId?,parent,prompt,signal,delivery,agentOptions})`；本地子级可后续消息/冷恢复；`delivery:'caller'` 不向父注入 completion notice，但本地子级仍进 parent catalog；`ctx.subagents.sendMessage(sender,targetId,content,{signal})` 对目标 step steer/空闲唤醒/冷恢复；`ctx.subagents.interrupt(targetSessionId,{kind:'user'})`；`subagent/end` 事件带 `id,parentSessionId,stopReason,lastAssistantMessage`；`startActivation` 自然结算在活动与输入结束、最终 flush、handle dispose、释放 slot 后 resolve result；不删持久 session/catalog。
- `dsh-subagent-fork-in-process` README：子级 seed 父级**已完成轮次**，当前进行中 turn 永不包含；seed 是一次性快照，后来父更新不回流；子级继承父 preset/模型但 fresh tool scope、无父 authority；独立 preset 不支持。
- `dsh-client-ui-subagent` README：子代理会话在 Session 面板 `subagents` 区、子会话面包屑切换、右侧栏/子会话页 address `{parentSessionId, childSessionId, mode}` 打开；**普通 sidebar 省略子代理会话**；本地会话显示活跃/ token/时长；可继续子级接受后续 prompt；历史 one-shot 打开只读记录。
- `dsh-btw`：其「可见」是输入区气泡，载体是隐藏 subagent + custom fork provider + 全局 tool guard + 内存 jobs；它证明可以自定义 provider 把进行中内容打进 seed，但 v4 不照搬该 hack，采用官方 fork provider。

未验证（需最小探针/真实宿主）：

- 插件 `ctx` 直接 `ctx.get('subagents')`、`ctx.on('subagent/end')`、`ctx.on('agent/created')` 的权限与时序；
- `startActivation` 带 `delivery:'caller'` + 预留 childId 在真实宿主的持久化/子代理 UI 出现时序；`subagent/end` 对首次 activation 与后续冷恢复 `sendMessage` 是否都稳定触发；
- `agent/created` 中 `agent.ctx.get('tools').restrict({allow:[]})` 是否在首模型步前生效；旧分支插件重启后手工恢复的限制；
- 真实持久化 JSONL 下旧分支持久日志/子代理面板条目保留；
- 用户当前 host 是否实时加载了本插件的更新（实现后需重启/重载并探针）。

## 3. 改动点与干净度自审

- 新增 `branch-protocol.js`（纯协议）与 `call-branches.js`（分支生命周期单一 owner），避免把版本/pending/清理散落 index.js。
- 复用现有纯规则、say 排序/去重、admission、splitter/cap、TTS 队列；只替换语义判听后端与任务完成语音稿来源；不重写主流程。
- 必须同步修改 `single-brain.js` 白名单（B1 Speaker、B2 Talk）与测试；不改则实现即违反既有不变量。
- 写回：分支模式 W canonical 保持唯一事实；`writebackTurn` 不应把 Speaker/Talk 已播口语稿并入 rememberedText；实现时需最小改动并测试。
- 事件隔离：分支子会话的 `session/event`/`agent/assistant-stream` 不能进入 W 的 progress/workStates/写回/朗读/绑定逻辑；需在 index 入口按 `branchManager.isBranchChild` 早退（不改分支 session 本身事件）。
- 旧隐藏 T lane 在分支模式启用时停用；Talk 走分支，开关关闭保留旧机制回滚；避免隐藏 side 与可见 Talk 双轨同时跑。
- `callBranches.enabled` 初态建议实现为 true 但受 host 可用性 guard（无 subagents/fork provider/seq 时透明退回旧路径）；这与 v3「初态 false」不同，原因是用户要求开始实现且 host 缺失时安全回退；若需严格灰度可改回 false，需在实现/状态接口明示实际 enabled/available。
- 设计时已知未覆盖（后由 §7 实施复核补齐）：真实宿主运行时探针（仍未执行）、Meeting 逐段会议记录分支（已实现，转写基于 ASR 文本；不做 diarization/录音文件/总结）、客户端分支语义 barge（已实现 worklet+legacy，真实浏览器手感待验证）、插件重启后旧分支工具限制的持久 childId registry（已实现，真实冷恢复待验证）。

## 4. 内部冲突与自审发现（严重度）

1. **高：官方 fork 只含已完成轮次 vs 「当前会话上下文」**（C2/F1）。当前方案用已完成 seed + 初始 brief + W 更新新拉。语义上不能把进行中原文当已继承；若用户不接受，需要自定义 provider（复杂）；当前按先前「其他按你推荐」默认接受。
2. **高：子代理可见面不是普通侧栏**（C1/F2）。用户先前要求「可见、可接受侧栏增长」，后问「能否类似子代理会话」；v4 选择子代理 UI。需在最终回复明确：可见在 Session 面板 Subagents 区/面包屑/子会话页，不在普通 sidebar/搜索。若理解相反，需要回改载体。
3. **高：角色无工具限制时序/旧分支重启后安全**（C8/C16/F4）。`agent/created` 限制时序待验证；旧分支在插件重启后手工打开可能没有插件限制。本轮实现持久 childId registry + created 钩子尽量覆盖；若不能保证，需要 DSH preset/guard 方案并如实披露。
4. **高：single-brain 白名单**（C6/F3）。Speaker/Talk 分支是新的用户语音来源，必须新增 B1/B2 并测试；不能绕过直接 llm。固定短模板作为系统兜底提示需在文档/测试中明确。
5. **中：`subagent/end` 对冷恢复 follow-up 是否触发、文本 shape**（C15/F5）。若只对 startActivation 触发，后续复用需改监听 `session/event`（childId + turn/end）或 `agent.whenIdle`；最小 fake 测试必须模拟；真实探针待补。
6. **中：Speaker 在 W turn/end 后新拉时 W seq 稳定性**（C2/F6）。若 turn/end 事件回调时 `session.seq` 尚未包含最后事件，fork 会缺本轮；实现需在事件后读取稳定 seq（或等 flush/下一 tick）并测试；失败则 fallback。
7. **中：Speaker 写回/播放账本**（C6/F7）。必须避免口语稿被写回鱼脑/人格；分支模式写回只取 canonical W final；需加测试。
8. **中：硬规则 W 任一持久事件都新拉，W 活跃时分支易 stale**（C10/F8）。语义上最严格符合用户要求；代价是新拉频繁、延迟/stale 丢弃；先前用户接受「其他按推荐」，已定重试一次上限；需真实语音延迟实测。
9. **中：Talk 分支默认启用 vs 旧配置 talk.enabled=false**（C7/F9）。v4 沿用 v3 推荐：分支模式可用时 Talk 默认走可见分支，忽略旧 lane；关闭 callBranches 保留旧行为。需在 status/config 明示，避免用户误以为 talk.enabled=false 仍静音。
10. **原剩余范围项（实施复核已补两项）**：Meeting 逐段记录分支、客户端分支语义 barge（worklet+legacy）已在实施后复核补齐；输入区 dock 卡片仍未做，会议录音文件/说话人分离/会议总结未做。真实宿主与真实浏览器手感仍标未验证。

## 5. 最小验证计划与结论

实现前最小验证：
1. 已读取 `dsh-subagent`/`dsh-subagent-fork-in-process`/`dsh-client-ui-subagent` README+源码，确认 API 名称、provider、catalog 可见面、fork 种子边界、`subagent/end` 字段（[事实]，来源如上）。
2. 已核对 dsh-base 默认包含 subagent/fork provider（[事实]）；当前会话工具列表含 subagent/subagent_fork，佐证宿主提供 subagent 能力（[推断]真实插件 ctx 可访问）。
3. 实现后用 fake host 单测 + 构建 + 全量 tests 验证协议/版本/复用/新拉/fallback；真实 DSH 最小探针（在真实插件上下文创建测试 Listener 分支、查看 Subagent 面板、验证 restrict 时序）需要重载插件后执行，当前尚未做 → [待验证]。

结论：**方向符合用户最新「类似子代理会话且带原会话上下文」的询问；相比 v3 更干净、更贴合 DSH 原生机制，可见面/进行中上下文/重启后旧分支限制是本版主要偏差和风险；待这些点确认/测试后再宣称完成。**

## 6. 实现前已定决策（按用户「其他按你推荐」与先前确认）

- 分支载体使用本地子代理（provider `fork`、`delivery:'caller'`）；不删除旧分支；W 任一 seq 更新必须新拉；同 W 版本同角色/范围复用。
- 规则快路径不写分支历史；Listener/Speaker 分开；短回复也走 Speaker；Talk 在分支模式默认开；会议默认只记不答；工具运行中仅下一步 steer；不自动清理；单脑白名单扩展。
- 本轮实现范围：Listener + Speaker + Talk + Meeting 逐段记录分支 + DSH host + 客户端分支语义 barge（worklet + legacy）+ 协议/配置/测试；不包含会议录音文件/说话人分离/总结与输入区 dock 卡片。

## 7. 实施后复核（2026-12-18）

- 已实现核心 MVP：DSH 本地 fork 子代理分支管理器、Listener/Speaker/Talk 分支、W 原文 TTS 抑制与 Speaker 口语稿接管、W 写回 canonical 隔离、分支 child 事件隔离、工具限制钩子与持久 childId registry、Talk 取代隐藏 T、配置/状态/单脑白名单/测试/构建。
- 实施复核补齐：① Meeting 可见分支（role:'meeting'，`meetingMode=true` 时把进入 Listener 的语音异步生成逐段忠实笔记，追加到 `STATE_DIR/meeting-notes.jsonl`；`GET /__lysmor-companion/voice/meeting/notes?session=&limit=` 只读；不写 W 记忆/outbox，无工具，不做录音文件/说话人分离/总结）；② 客户端分支语义 barge：`/voice/status.callBranches.available && enabled!==false` 时 worklet 主路径与 legacy 回退路径都进入分支模式——声纹不再触发 probe 门控/取消，只 duck，不本地 suspend/commit；`/voice/say` 返回 ignored 时恢复播放，accepted 或旧路径 fallback 才 commit 停播；非分支模式保留原 barge 门控。
- 自动化证据：`node build.mjs` 成功；`node --test tests/` 979 项，978 pass、0 fail、1 skipped；`src`/`lib` 44 文件哈希一致。新增测试覆盖协议解析/拒绝/fallback（含 Meeting prompt/记录解析）、分支首次创建/同版本复用/W 更新强制新拉且旧分支保留/超时 interrupt/stale 重试/角色隔离、config 默认与归一（含 meetingTimeoutMs/meetingMaxTokens）、`semanticJudge` 注入与唤醒早停、单脑白名单、客户端分支语义 barge（只 duck、由 bargeOutcome 决定 resume/commit）、Meeting/静态接线断言。
- 复核实测差距（仍属未验证，不虚报）：真实 DSH 宿主重载后的 `ctx.get('subagents')`/fork provider 运行时行为、子代理面板实际可见性、`agent/created` 工具限制时序、冷恢复 `sendMessage` 的 `subagent/end` 与旧分支恢复只读，均只通过源码/文档与 fake host 单测核对，尚未在真实通话中执行探针。
- 残余范围：Meeting 只做逐段文本笔记（写入本地 `meeting-notes.jsonl`，不写 W 记忆/outbox），不做说话人分离（仅带声纹参考标签）、录音文件保存或会议总结；客户端分支语义 barge 已改 worklet+legacy 路径，真实浏览器 AEC/AudioWorklet 手感与 `/voice/say` 响应时延仍需真机验证。默认 `callBranches.enabled=true` 但受 host 可用性 guard，host 不可用时透明退回旧路径；这是对 v3「初态 false」的偏离，用户可在 config 关闭。
- 风险：官方 fork 种子仍只含 W 已完成轮次；当前实现严格保证 W 任一 seq 更新→旧分支冻结不发送、下一次新拉；W 活跃期分支可能频繁 stale/新拉（用户已接受增长/不自动删）。

## 8. 真机首测诊断与修复（2026-12-18 12:33–12:42）

- 现象：用户重启后说「我已经重启了，现在测试一下。」没有语音回复。
- 子代理证据：`C:/Users/Administrator/.dsh/lysmor-companion/call-branches.json` 只有 1 个 listener 子会话 `ee9fe5e6-4104-4e2c-9926-ac642c6f90e9`，label「通话导演 · 12:33:46」；没有 Talk / Speaker 子会话。
- 子会话 transcript（zstd 多帧解码）：子会话 createdAt `12:33:46.123`；`subagent/descriptor` `12:33:48.962`（fork 种子耗时约 2.84s，继承父会话 2 万余事件）；prompt 送达 `12:33:49.398`；request header 继承 `reasoningEffort=high, maxTokens=160`；assistant 最终 JSON `12:33:56.354`：`{"target":"her","respond":true,"route":"talk","action":"respond_talk","urgency":"low","confidence":0.72,...}`；turn/end completed `12:33:56.433`。
- 根因：不是语义拒绝。旧默认 `listenerTimeoutMs=2500` 从请求起始计时，早于 fork 种子完成与模型输出触发 `branch-timeout`；Listener 失败按设计 fail-closed 为 other/ignored，未向 W 交付用户话，W 没有 turn/end，因此不会启动 Speaker/Talk。模型判断本身是合法的 `target=her/respond=true/route=talk`，且 confidence 0.72 > 0.65，只是到达太晚。另：旧 `talkTimeoutMs=5000` 对第二次 fork 启动 + 生成也不足；child 继承父会话 `reasoningEffort=high` 导致小 JSON 也做长推理（约 7s）。
- 修复：`callBranches.reasoningEffort` 默认 `off`（可选 off/low/medium/high/inherit），经 `agentOptions.reasoningEffort` 覆盖分支子会话继承的 high；默认超时改为 Listener 12000 / Speaker 15000 / Talk 12000 / Meeting 10000（manager 与 index fallback 同步）；Listener 失败结果缓存立即失效；`/voice/status.callBranches` 暴露 `reasoningEffort`。
- 验证：`node build.mjs` 成功；`node --test tests/` 979 项，978 pass、0 fail、1 skipped；src/lib 44 文件零漂移。修复后的真机通话尚未复测（需先重启加载新 lib），不能宣称已真机验收通过。
