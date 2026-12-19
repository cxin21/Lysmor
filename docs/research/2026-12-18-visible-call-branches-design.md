# Lysmor 通话分支设计 v4（DSH 子代理会话作为可见通话分支）
> **文档状态：canonical（当前有效设计/规范）** · 导航见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)；位于 research/ 的 canonical 例外（v4 通话分支协议）

> 状态：设计稿 v4（2026-12-18）。v4 取代 v3 的「普通 fork 后 detach 成未分组临时会话」载体；v1–v3 中角色、协议、W 唯一执行、W 更新必须新拉、不自动删除旧分支等约束保留。
> 基线：分支 `fix/minimal-verify-repairs` 提交 `aa86bd8`；DSH `0.3.0-rc.3`；参考 `dsh-subagent` / `dsh-subagent-fork-in-process` / `dsh-client-ui-subagent` 文档与源码，以及 `dsh-btw` 1.4.10。
> 最新依据：用户问「没有临时会话那能否做成类似子代理会话呢，只是这个会话有原会话上下文」，随后要求「设计自审后先写设计文档，然后做最小验证，没有问题则开始实现」。

## 0. 用户原话与约束

原始需求（逐字）：

> 音/视频通话的时候，他需要就是先根据当前的会话，然后切出来一个这个临时会话分支（类似或dsh其他机制能继承上下文的），然后在里面判断就是需不需要回应啊（不能仅凭声纹判断，因为可能有会议记录的场景），或者是需要插入会话什么的这种逻辑，然后任务完成回复我的时候也是一个这个会话分支分析应该怎么语音回复我而不是直接完整读出来给我

追加硬约束：

- 分支要能看到，不要隐藏；
- 「且如果原会话有更新时必须新拉会话分支」；
- 「可接受侧栏版本增长，不自动删除旧分支，且旧分支不能是和主会话相同的侧边工作区会话而是临时会话；其他的按你自己推荐」；
- 允许改用类似子代理的会话，只要「这个会话有原会话上下文」。

### 0.1 需求拆解

| 编号 | 需求 | v4 设计落点 |
| --- | --- | --- |
| R1 | 音/视频通话时 | 仅 `voice`/`video` 通话启用通话分支；普通文字会话不建 |
| R2 | 根据当前会话切临时分支、继承上下文 | 用 DSH 本地子代理（provider `fork`，`inheritsParentContext`）创建子会话；官方 fork 种子是父 W 到最近完成轮次的上下文；初始任务消息补当前进行中状态 brief（不是种子 hack） |
| R3 | 在分支内判断是否回应，不能仅凭声纹，会议场景 | Listener 子代理分支做语义/语境判断；声纹只作证据与毫秒级声学门；会议模式默认只记不答，唤醒/称呼/直接提问才回应 |
| R4 | 判断是否插入会话 | Listener 输出结构化建议；插件校验 + 现有 gate/admission 在 W 上执行；分支不调工具/不操作 W |
| R5 | 任务完成由分支分析如何语音回复，不完整读 | Speaker 子代理分支读取 W canonical 结果，产出口语 SpeechPlan；TTS 只读口语稿，W canonical 保留屏幕与写回；失败短模板/静音，不退回读全文 |
| R6 | 分支可见 | 本地子代理会话进入父会话的 `subagent/catalog`，在 DSH **Session 面板的 Subagents 区 / 面包屑切换 / 子会话页**可见可打开；普通侧栏不列子代理（DSH 设计）。不再使用普通 fork/detach/未分组方案。 |
| R7 | 原会话更新必须新拉 | 每分支绑定创建时 `baseSeq = W.session.seq`；发送前/返回后若 W seq 增加（任何持久事件）→ 旧分支冻结不再接收插件请求；下一次必须从最新 W 新建子代理分支；旧分支保留可见，不自动删 |
| R8 | 旧分支是临时会话、不自动删除 | 不再把分支挂进普通侧栏/工作区；本地子代理会话天然不是主工作区会话；自然结算会释放 live handle，但持久日志与 catalog 保留；插件不调用删除/归档；历史子代理可在 Subagents 列表查看/打开（冷会话可继续手动查看） |
| R9 | 复用/新建清晰 | W 未更新 + 同角色/同通话或任务范围 + 分支健康才可复用（对同一子会话发后续消息）；W 更新/角色或模式变化/分支失效/用户另开 → 从最新 W 新建；永远从 W 创建，不从分支再建子代理 |
| R10 | 干净实现 | 只使用 DSH 公开 `ctx.subagents` API 与持久事件；不手拼 seed、不写未知 session 事件、不复制 dsh-btw 的隐藏子代理/自定义 fork provider 作为载体；禁止直接 LLM 生成用户语音（single-brain） |

### 0.2 非目标 / 本轮不扩展

- 不修改主 W 的工具执行/任务规划/记忆写回主路径；不将 W 变成并行多写者。
- 不引入自定义 context-inclusive fork provider 把进行中 turn 原文塞进 seed；进行中状态用初始 brief 表达，W 一更新就新拉。
- 不删除、不自动归档、不设 retention 自动清理旧分支。
- 不绕过 single-brain；不使用 `ctx.llm.stream` 直接生成用户可见语音稿。
- 不实现每句一个分支；分支按角色+范围+W 版本复用。

## 1. 结论摘要

采用 **W 本地子代理通话分支（星型）+ W 唯一执行 + 主 W 更新即新拉**：

1. **分支本体**：`ctx.subagents.startActivation({ provider: 'fork', label, name, childId, parent: W, prompt, delivery: 'caller', signal, agentOptions })`。`fork` provider 在 DSH 0.3.0-rc.3 的 dsh-base 中默认挂载；本地子代理会话持久化并进入 W 的 Subagents 目录，可在 Session 面板 Subagents 区/面包屑打开；不会进入普通侧栏。
2. **不污染 W**：使用 `delivery: 'caller'`，结果由插件接收，不向 W 注入 completion notice、不写 W；子分支会话只在自身日志记录。`subagent/end` 持久事件携带 stopReason 与最终 assistant blocks，插件据此拿结果。
3. **角色**：Listener（通话导演，语义判听）、Speaker（语音表达，产口语稿）、Talk（可见闲聊分支）、Meeting（会议记录策略/后续录音分支）均为只读、无工具、无写回分支；W 仍是唯一事实源/执行者。
4. **W 更新硬规则**：分支 metadata 记录 `baseSeq`；`W.session.seq` 任一增加即 stale/冻结；旧分支留在 Subagents 目录可见，不删不归档；下一次请求从 W 新版本重新 `startActivation`。同一 W 版本内同角色/范围复用同一 childId（首次用 `startActivation`，后续用 `ctx.subagents.sendMessage(W, childId, ...)` 冷恢复）。
5. **因果**：Listener 只给建议，经插件 schema/一致性/freshness 校验后交现有 admission；Speaker 只产口语稿，经既有 splitter/cap 后入 TTS；W canonical 不被替换、不重复写回；插件在通话分支模式下关闭 W 原文流式/整段 TTS。
6. **可见性**：原生子代理 UI 即分支列表（Session 面板 Subagents 区、面包屑、子会话页）；输入区卡片是可选的易失摘要，不再是分支可见性的唯一来源。

## 2. 不变量

1. **单写者/单一事实源**：W 的 session log 是唯一事实源；分支不 steer/cancel W、不调工具、不写记忆/文件。
2. **分支是快照**：官方 fork 种子只含创建时已完成的父轮次；之后 W 变化不会回流旧分支，必须新拉；不用 live brief 冒充继承。
3. **一次通话/任务一个分支版本**：同一 W seq + 同角色 + 同范围 + 健康才复用；永不一分支多用或从分支再 fork。
4. **旧分支只冻结不删除**：冻结 metadata + 释放 live handle（自然结算或超时 interrupt），不调用 session 删除/归档；catalog/日志保留。
5. **失败安全**：Listener 超时/解析失败/stale → 不回应不插入（显式唤醒/停止规则优先）；Speaker 失败 → 固定短模板或静音，绝不朗读 W 全文。
6. **快慢分离**：声纹/回声/唤醒/停止等规则仍是毫秒级；语义灰区才进 Listener；声学 duck 不作为插入 W 的决定。
7. **角色隔离**：分支继承 W 的 preset/模型，但通过 `agent/created` 同步对子代理 scoped `tools.restrict({ allow: [] })`，并要求只输出 JSON/纯文本；不调用工具、不写回。
8. **语音来源**：Speaker/Talk 是新的用户可见语音来源（DSH 子会话），必须显式扩展 `SPEAK_SITES` 并测试；Listener/Meeting 不产用户语音。

## 3. 角色与协议

### 3.1 角色表

| 角色 | 分支范围（复用键） | 创建/复用 | 输入 | 输出 | 对 W |
| --- | --- | --- | --- | --- | --- |
| Listener / 通话导演 | 同通话（`role=listener` + 通话实例） | 首次语义请求 `startActivation`；W seq 未变复用 `sendMessage`；W 更新/新通话/失效新拉 | 当前语音文本、声纹/唤醒/回声证据、规则初判、W 当前 turn/phase/toolRunning/任务 digest、最近语音、会议策略 | `{target,respond,route,action,urgency,confidence,reason}` | 否；只建议 |
| Speaker / 语音表达 | 同任务/同 turn 语音请求 | 在 W 完成更新后从最新 W 新拉；同 W 版本重试可复用 | W canonical 最终结果（种子已含）、任务完成状态、用户上一句、通话模式、最近已说摘要；不含思维链/工具参数 | `{speak,text,style,priority,followUp,reason}` | 否；只入 TTS |
| Talk / 闲聊 | 同通话 | 首次闲聊请求创建；W 未更新可复用；W 更新新拉并带前序闲聊摘要 | 当前语音、简短通话语境、前序 Talk 摘要 | 口语短答（也可 JSON/speech plan） | 否 |
| Meeting / 会议记录 | 同会议（会议模式） | 会议模式开启时创建；W 更新则新拉并带会议摘要 | 带说话人标签转写、会议策略、已有摘要 | 会议笔记/摘要 | 否；写回须 W 明确执行 |

### 3.2 Listener 协议（建议）

```json
{
  "target": "her | other | uncertain",
  "respond": true,
  "route": "work | talk | note | newtask | stop | backchannel | none",
  "action": "ignore | note | respond_talk | steer_work | cancel | inject",
  "urgency": "low | normal | high",
  "confidence": 0.0,
  "reason": "简短中文理由"
}
```

- 插件按 schema/白名单/一致性（target=other→respond=false；action=ignore→respond=false）/置信度/freshness 校验；非法/超时/stale 默认不回应不插入；显式 stop 规则直接取消。
- 规则快路径（声纹阈值、回声、唤醒/称呼、停止词、整句 backchannel）仍毫秒级决定，不调分支；结果写插件决策日志/状态接口，不伪造模型分支历史（沿用 v3 推荐 A）。
- 会议模式：prompt 与策略默认只记不答；唤醒词/称呼/明确对她说/直接提问才 respond；不因声纹是 owner 就插入 W。
- **W 更新硬规则**：每次请求前后核对 `W.session.seq === branch.baseSeq`；返回时不等则丢弃；若允许最多用最新 W 重试一次，否则安全兜底；旧分支冻结保留可见。

### 3.3 Speaker 协议

```json
{
  "speak": true,
  "text": "纯口语稿，无 Markdown/代码/长路径",
  "style": "progress | completed | question | confirm",
  "priority": "normal | high",
  "followUp": false,
  "reason": "为什么这样说"
}
```

- 输入仅 W canonical 最终/里程碑文本与任务状态；不得新增事实/声称未完成已做；不读 W 思维链/工具参数；问题回答尽量一两句，细节引到屏幕。
- 插件仍用 `splitter/sanitize/capSpeechText/speakMaxChars` 做保险；TTS 只收 `text`。
- 失败/超时/非法/stale → 固定短模板（如「这边做完了，详细结果在屏幕上了」）或静音；绝不回退读 W 全文。
- 写回：W canonical 仍是写回鱼脑的唯一事实；Speaker 口语稿是派生展示，**不进入 rememberedText/记忆/人格写回**（分支模式写回跳过 spoken 账本，只写 W final）。

### 3.4 端到端流程

**A. 通话收到一句语音**：客户端 VAD/ASR/声纹 → 客户端声学快速 duck/暂缓播放（不凭声纹直接 commit 插入 W）→ `/voice/say` seq/t0/重排/去重 → 规则快路径（命中则在插件决策日志/卡片记录，不调分支）→ 灰区：校验 branch host 可用；读 W latestSeq；同通话 Listener 分支 `baseSeq===W.session.seq` 且健康则 `sendMessage` 复用，否则 `startActivation` 新拉（`childId` 预生成、`delivery:'caller'`、provider `fork`）→ 监听 `subagent/end` 取回输出 → 解析校验 freshness → 映射 admission：ignore/note/respond_talk/steer_work/cancel/inject；W 在期间更新则丢弃/最多新拉重试一次；旧分支保留在 Subagents 列表。

**B. 任务完成语音回复**：W 完成 `turn/end`（通话模式）→ 分支模式关闭 W 原文流式/整段 TTS（保留屏幕/进度/写回）→ 读取 W 最新 seq 与 canonical final → 新建 Speaker 子代理分支（种子含已完成轮次/此结果；`prompt` 附任务/call 摘要与 canonical 文本）→ `subagent/end` 取 SpeechPlan → 校验 freshness（W seq 未再变）/voiceMode 仍在通话 → `enqueueTurnFinalText`/现有 TTS 队列只入口语稿 → 失败短模板/静音；W 更新后旧 Speaker 冻结，下一次新拉。

**C. 会议模式**：配置开启 meetingMode（或后续会议 UI）→ Listener 使用会议 prompt/策略：非点名只记不答，不自动 steer W；Talk 仅在明确被叫/直接提问时经分支回复；会议文本不自动写 W 记忆，用户明确要求时由 W 执行。Meeting 专用记录分支：开启 meetingMode 后，进入 Listener 的每段语音异步交给可见 Meeting 分支生成一条忠实笔记（`role:'meeting'`；W 更新即冻结旧分支/新拉；失败/非法不写笔记），追加到本地 `STATE_DIR/meeting-notes.jsonl`，不写 W 记忆/outbox；`GET /__lysmor-companion/voice/meeting/notes?session=<sid>&limit=` 只读读取。只做逐段笔记，不做说话人分离、录音文件存储或会议总结。

**D. Talk 闲聊**：`/voice/say` 路由 talk 且分支模式可用时，走可见 Talk 子代理分支（同通话复用/W 更新新拉）；返回文本经现有 `queueSpeak` 入父会话语音队列；旧隐藏 T lane 在分支模式停用；分支模式关闭时保留旧行为。

## 4. 分支复用/新建矩阵

| 场景 | 动作 | 原因 |
| --- | --- | --- |
| W seq 未变 + 同通话 Listener 连续语义判听 | 复用同一子会话，`subagent.sendMessage` 发后续请求 | 快照仍最新；不新增分支 |
| W 任一持久事件 seq 增加（用户消息、assistant、tool、turn 边界、任务更新） | **旧分支冻结不再发请求；下一次从新 W 新拉对应角色子分支**；旧分支保留在 Subagents 列表 | 用户硬要求；官方 fork 不会回流后续 W 更新 |
| 新通话/模式/角色契约变化 | 新拉对应角色分支（从最新 W）；旧分支保留 | 通话边界/契约不同 |
| Speaker 任务完成 | W 完成更新后从最新 W 新拉 Speaker（同 W 版本重试可复用） | 必须拿到刚完成结果；完成前建则种子不含结果 |
| W 在分支运行中更新 | 返回判 stale 不应用/不朗读；最多用最新 W 新拉重试 1 次；否则安全兜底 | 防止旧快照影响新 W |
| Talk 同通话 W 未更新 | 复用 Talk 子会话；W 更新则新拉并带前序摘要 | 强制性规则覆盖 Talk |
| 分支超时/损坏/卡死/预算超 | interrupt 停止 live 分支（不删 session/catalog），标 unhealthy；下一次新拉 | 坏分支不作可信来源 |
| 无 W 历史/无 seq | 若没有 seq 不能绑定版本：不创建版本分支，按安全默认/旧路径回退 | 不伪造 seed/版本 |
| 用户手工在分支输入 | 不触发 W 动作，不消费为插件结果；保持无工具/只读 | 分支可见可交互，但编排只认插件请求 |
| 旧版本分支 | 保留在 Subagents 目录，冻结不再接收插件请求；不自动删除/归档 | 用户确认可接受增长、不自动删 |

> 一句话：**W 没变、同角色同范围同通话/任务、分支健康 → 复用同一子会话；W 一更新 → 旧分支冻结保留可见，必须从最新 W 新拉；永远从 W 创建、不从分支创建。**

## 5. DSH 机制映射（0.3.0-rc.3，已读源码/文档）

| 需求 | DSH 机制 | 规范用法 | 限制/注意 |
| --- | --- | --- | --- |
| 本地子代理会话/可见 | `ctx.subagents.startActivation`（`@deepseek-ai/dsh-subagent`）；`@deepseek-ai/dsh-base` 默认挂载 `dsh-subagent`、`dsh-subagent-fork-in-process`、`dsh-subagent-spawn-in-process` | `provider: 'fork'`；`delivery: 'caller'`；传 `childId` 预留身份（必返回 messageId）；`label`/`name` 进 catalog；本地子会话持久化并进入父 W 的 `subagent/catalog` | 本地子级不是普通侧栏会话；DSH `dsh-client-ui-subagent` 明确普通 sidebar 不含子代理；`delivery:'parent'` 会向 W 注入完成通知，不用 |
| 分支可见 UI | `dsh-client-ui-subagent`：Session 面板 `subagents` 区、子会话面包屑切换、`dsh-resource://subagentchat/session/<child>?parent=<parent>&mode=<mode>` 右侧栏 tab；历史本地子会话可打开/只读记录/继续 | 分支由 native subagent catalog 展示；输入区卡片只是附加摘要 | 子代理不会出现在普通侧栏/搜索；用户此次明确接受「类似子代理会话」；若之后要求普通侧栏再改 |
| 原会话上下文继承 | `dsh-subagent-fork-in-process` 声明继承父上下文；manager 在 `forkAsOf = parent.session.seq` 读取事件并在最后一个 `turn/end` 截断作为 seed | 用官方 fork；初始 prompt 可附当前 turn/phase/digest brief | 只含**已完成轮次**，不含当前进行中 turn；没有 live 回流；要更强继承需自定义 fork provider（复杂、不采用） |
| 驱动/续聊/取结果 | `startActivation` 返回 `{childId,name,messageId,result,dispose}`；本地子级可继续/冷恢复；`ctx.subagents.sendMessage(sender, targetId, content, {signal})`；`ctx.subagents.interrupt(childId,{kind:'user'})`；`subagent/end` 生命周期事件带 `id/parentSessionId/stopReason/lastAssistantMessage` | 首次 `startActivation`；同 W 同角色复用 `sendMessage`；以 `subagent/end` 匹配 childId 取输出；超时 `interrupt`（不删除）；自然结算自动关闭 admission/释放 handle；不调用 dispose 删除会话 | `sendMessage` 只返回 messageId；要监听 `subagent/end` 取后续输出；本地父级投递需要 persistence，caller 投递若 persistence 存在仍持久化；真实宿主存在 persistence |
| 分支只读/无工具 | `agent/ctx` scoped `tools.restrict({allow:[]})`；`agent/created` 事件；`ctx.tools.guard` 可作纵深 | 在分支 childId 预登记后，`agent/created` 同步调用 `agent.ctx.get('tools').restrict({allow:[]})`（沿用 T adapter 模式）；Cold resume 再次触发 created 时重施；角色 JSON 契约写进 prompt | 需运行时探针验证 created 在首模型步前生效；持久映射丢失时旧分支手工 resume 可能无工具限制，需持久 registry 或后续补强 |
| 旧分支保留/不自动删 | 自然结算 `finishDisposal`：capture result → dispose handle → 移除 resident/释放 slot → 发 `subagent/end` → resolve result；**不删除持久 session/catalog**；catalog 事实保留在父 Session | 不调用删除/归档；不自动清理；不调用 dispose 去删历史；只 `interrupt` 在途 | 旧分支冷会话可被用户打开/继续；持久日志保留；需要真宿主探针确认 UI 历史保留（源码 README 支持） |
| 并发/容量 | `maxActiveSubagents` 默认 8/tree；本地运行结束后释放槽；catalog 历史不占槽；冷恢复占槽 | 每树活跃分支数受 DSH 容量控制；超限返回 `ACTIVATION_LIMIT_REACHED`，插件 fail-safe 降级不伪造成功 | 旧版分支多但冷的不占槽；同时活跃分支建议远低于 8；不做排队自旋 |
| 禁止污染 W | `delivery:'caller'` 不向父级发 completion notice；本地子级仍进 catalog | 插件直接用 `subagent/end` 或 activation result；不把子分支输出当 W 消息 | 若误用 parent delivery 会写 W/触发 W 更新；禁止 |
| single-brain | `src/single-brain.js` `SPEAK_SITES`；`tests/single-brain.test.mjs` | 新增 B1 `speaker-branch`、B2 `talk-branch`；分支是 DSH 会话；Listener/Meeting 不产用户语音 | 不能绕过白名单或直接 `ctx.llm.stream` 产语音稿；固定短模板定性为系统兜底提示，不是模型生成 |
| 订阅事件 | `ctx.on('subagent/end', info => ...)`；`ctx.on('agent/created', ...)`；保留现有 `session/event` 管线但按 branch childId 隔离，避免分支进入 W 进度/朗读/写回 | 分支 manager 用事件驱动，不轮询 ownEvents/status | `subagent/end` 从插件 ctx 是否收到所有 scope 需最小验证；兜底可用 activation.result 对首次请求、session/event 对后续（待验证） |

### 5.1 v4 对 v3 的修正

- 取消普通 fork + `workspace.detachSession` + 未分组临时会话载体；改用 DSH 原生子代理会话（用户提出的「类似子代理会话」）。
- 不再声称分支出现在普通侧栏/搜索；可见面改为 Subagents 面板/面包屑/子会话页（DSH 设计）。
- fork 种子只含父已完成轮次（官方 provider 限制）；不再声称显式 atSeq 能包含进行中轮次。当前进行中状态写入首条任务 brief；W 任何更新仍强制新拉。
- 分支创建无需 `atSeq`/`sessionController.fork`；继承上下文由官方 `fork` provider 完成；避免 v3 C15/C19/C21/C22 的 detach/孤儿/未分组假设。

## 6. 对现有实现的干净改动点（v4）

| 文件 | 改动 | 说明/测试 |
| --- | --- | --- |
| `src/turn/branch-protocol.js`（新增） | 纯函数：Listener/Speaker/Talk prompt builders、JSON 提取/解析/校验/一致性、SpeechPlan fallback、摘要裁剪 | 无 IO；单测解析/非法/stale/低置信/fallback |
| `src/turn/call-branches.js`（新增） | 版本绑定分支管理器：`request({role,parentAgent,scopeKey,prompt,label,maxTokens,timeoutMs,signal})`；记录 `{role,scopeKey,childId,name,label,parentSessionId,baseSeq,state,createdAt,requests}`；同 W 版本复用 `sendMessage`，W 更新冻结旧分支并新建 `startActivation`；pending 由 host `onChildEnd` 解决；超时 interrupt；不删除；DI host；`isBranchChild`；列表/状态；dispose 清理定时器不删会话 | 新 `tests/call-branches.test.mjs`：首次创建、同版本复用、W 更新必新拉且旧分支保留、超时/错误、stale 重试一次、角色隔离映射、不调用删除、并发锁 |
| `src/turn/addressee.js` | `createAddresseeJudge` 增加可选 `semanticJudge` 注入（接收 text/acoustic/context/config），保留默认 callModel 路径与全部规则；语义分支返回 target/confidence 交现有 `decideAddressee` | 旧测试不变；新增 semanticJudge 测试 |
| `src/turn/classifier.js` / `say.js` | `classifyUtterance`/say 透传 `session`、`utteranceId`、`acoustic` 给 classifier；不改变路由校验/规则快路径 | 旧测试兼容；新路由测试 |
| `src/index.js` | 导入协议/管理器；创建 `createSubagentBranchHost(ctx)`（`ctx.get('subagents')`、provider `fork` 检查、`startActivation`/`sendMessage`/`interrupt`、`ctx.on('subagent/end')`、`agent/created` 限制无工具）；懒创建 `branchManager`；`callBranchesEnabled` 检查 config + host 可用；Listener 合并请求缓存（同 utterance addressee+route 共用一次分支）；Speaker 在 W `turn/end` 完成后新拉分支并把口语稿入现有 TTS；分支模式关闭 W 原文流式/最终朗读（`speakStreamFrame`/turn-stopping/写回分支保护）；分支 child session 事件从 W 处理管线隔离；Talk 路由分支模式走 Talk 子分支并停用旧隐藏 T lane；`/voice/status` 增加 `callBranches` 状态；single-brain/清理 | 大量接线，最小验证探针后实现；集成测试用 fake ctx；不破坏旧测试 |
| `src/single-brain.js` + 测试 | `SPEAK_SITES` 增 `B1 speaker-branch`、`B2 talk-branch`；更新 single-brain 测试 | 禁止直接 LLM 绕过 |
| `src/config.js` | 新增 `callBranches` 默认块：`enabled`、`provider:'fork'`、`listenerTimeoutMs`、`speakerTimeoutMs`、`talkTimeoutMs`、`maxTokens`、`listenerMinConfidence`、`meetingMode`、`fallbackSpeech`、`retryStaleOnce`；BOOL/NUM 归一、defaults 合并；configMeta 增加说明；不设自动删除/清理配置 | config 测试；既有配置缺省补默认；不自动删除 |
| `docs/research/2026-12-18-visible-call-branches-design.md` / `docs/review/...self-review.md` | 更新 v4；保留 v3 历史变更记录 | 文档一致性 |
| 新测试 | `tests/branch-protocol.test.mjs`、`tests/call-branches.test.mjs`、`tests/call-branches-wiring.test.mjs`（视 index 可测性）、更新 single-brain/config/addressee/classifier 测试 | 先最小验证后实现；全量回归 |

### 6.1 兼容/回滚

- `callBranches.enabled` 控制开关；分支 host 不可用（无 subagents/无 fork provider/无 seq）时自动退回旧行为，不破坏现有语音。
- 关闭开关恢复当前 aa86bd8 行为；打开且 host 可用时：Listener 语义走分支、Speaker 接管任务完成 TTS、Talk 走分支、旧隐藏 T lane 停用。
- 打开但分支单次失败：Listener 不插入/不回应；Speaker 固定短模板或静音；不退回读 W 全文；status 报告最近错误/分支状态，不伪造成功。
- 旧分支不自动删/归档；仅用户手动在 DSH UI 管理；超时/超额只 interrupt live，不删除会话。

## 7. 实现范围说明与验收

本轮已实现：分支协议、分支管理器、DSH subagent host（start/send/interrupt/end）、Listener 语义合并判听、Speaker 任务完成口语稿与 TTS 接管、Talk 分支路由/旧 T 禁用、**Meeting 可见会议记录分支（逐段笔记落本地 JSONL，只读 notes 接口）**、**客户端分支语义 barge（worklet 主路径 + legacy 回退：声纹只 duck，不本地 suspend/commit；`/voice/say` 语义结果 accepted/fallback 才 commit，ignored 恢复播放）**、config、single-brain 更新、测试、构建。不包含：会议录音文件保存/降噪/说话人分离、会议总结生成、输入区 dock 卡片。

验收：1) 真实/伪 host 上首次 `startActivation` 创建子会话；同 W 版本复用 `sendMessage`；W seq 任一增加后旧分支冻结不再发送、下一次新拉；旧分支不删且 `isBranchChild` 保留。2) `subagent/end` 输出解析、超时 interrupt、非法/stale fail-safe。3) Listener/Speaker/Talk 协议校验、single-brain 白名单。4) Speaker 接管后 W 原文不入 TTS、不完整朗读；失败短模板/静音；写回仍 canonical W。5) 分支事件不污染 W 进度/写回/朗读；旧测试与新增测试全绿、`node build.mjs` 后 src/lib 零漂移；真实宿主最小探针（fork 可见/限制生效）记录结果。

## 8. 设计内部冲突与处理

| 编号 | 冲突 | 决定/残余 |
| --- | --- | --- |
| C1 | 「临时分支」vs「可见」vs 子代理 | 采用 DSH 本地子代理会话：非普通工作区会话、原生在 Subagents 面板/面包屑可见，普通侧栏不列；用户此次明确接受类似子代理方案 |
| C2 | 原话「当前会话上下文」vs 官方 fork 只含已完成轮次 | seed 用官方 fork 已完成前缀；初始 brief 带当前进行中状态；W 更新立即新拉；不采用自定义 provider 塞进行中 seed（复杂度/风险；需更强继承另议） |
| C3 | 实时打断低延迟 vs 分支回合慢 | 规则快路径 + 声学 duck 与语义 commit 分离；仅灰区进 Listener；分支超时/失败 fail-safe；不允许退回声纹直接插入 |
| C4 | 声纹/owner 自动插入 vs 不能仅凭声纹、会议 | 声纹只是证据/声学门；语义由 Listener；会议默认只记不答，唤醒/称呼/直接提问才回应；多说话人分离未解决 |
| C5 | 直接打断工作/思考 vs 工具安全 | 沿用决定：owner 工作相关且无工具运行/生成中 → cancelThenFollowup；工具运行中 → steer 下一步；stop → cancel；`/voice/interrupt` 停播与任务打断分开；不默认强制杀工具 |
| C6 | 分支生成语音 vs single-brain | 必须扩展 `SPEAK_SITES` B1/B2 并测试；所有用户语音来自 DSH 分支会话；固定短模板视为系统兜底；不得直连 LLM 生成语音稿 |
| C7 | 旧隐藏 T lane vs Talk 分支 | 分支模式启用且 host 可用时停用旧隐藏 T；Talk 改可见子分支；关闭开关保留旧行为 |
| C8 | 子代理继承父 preset/tools vs 只读无工具/角色 | 复用 W 模型与 preset；`agent/created` 对已知 branch child 同步 scoped restrict allow=[]；角色 JSON/prompt 写入消息；运行时验证生效时序；持久 registry 防止重启后旧分支失去限制（后续/本轮实现若可行） |
| C9 | 分支可见 UI vs 输入区卡片 | 原生 Subagents 面板/面包屑为可见事实源；输入区卡片可选投影；不依赖气泡持久 |
| C10 | W 更新必新拉 vs 侧栏/目录增长/成本 | 用户接受增长、不自动删；每次 W 更新新分支可能增加 Subagents 历史与 token；冷分支不占活跃槽；不做自动清理 |
| C11 | 规则快路径 vs 所有判断在分支 | 沿用推荐 A：规则结果在插件日志/状态/卡片可见，不伪造进分支；语义灰区进 Listener；若要求更强审计后续把规则决策摘要写入 W 外的插件决策日志/状态 |
| C12 | 分支可见可交互 vs 插件编排 | 分支只读无工具；插件只消费本插件请求对应的 `subagent/end` 输出；用户手工消息不触发 W；旧分支打开后保持只读限制 |
| C13 | 旧 modelBudget 600/250ms vs 子代理回合延迟 | 新独立预算：Listener 默认 2500ms（占位，可调）、Speaker 5000ms、Talk 5000ms；旧预算仅在关闭分支时生效；需实测调优 |
| C14 | 会议隐私 vs 分支持久 | 不存原始音频到分支，仅必要文本；会议模式显式提示；不自动删除（用户要求），由用户管理；声纹不冒充多说话人分离 |
| C15 | 子代理输出事件 vs 请求关联/超时 | 每次只用保留 childId 的 pending 表 + 全局 `subagent/end` 匹配；同分支串行锁；超时/取消只 interrupt；结果文本来自 `lastAssistantMessage` blocks；若宿主事件不到达需探针/fallback |
| C16 | 子代理旧分支可见但无插件元数据（插件重启后） | 旧分支仍在 DSH Subagents 目录；插件只保证活跃期限制与不删除；重启后手工打开旧分支可能继承父工具，需要持久 registry/restore 限制（本轮尽量加持久 childId registry；否则列为残余风险） |

## 9. 待确认/最小验证清单（实现前）

1. DSH 0.3.0-rc.3 的 dsh-base 默认挂载 `dsh-subagent` + `dsh-subagent-fork-in-process`（已读 package/cordis patch；当前会话工具列表也暴露 subagent/subagent_fork，佐证可用）。
2. 从插件 ctx 调 `ctx.get('subagents').startActivation` / `sendMessage` / `interrupt` 及 `ctx.on('subagent/end')`、`agent/created` 的运行时行为（仅只读源码+单测 fake 未真宿主实测，需最小探针记录）。
3. `agent/created` 中 scoped `tools.restrict({allow:[]})` 是否在子级首模型步前生效；`subagent/end` 是否覆盖初建与冷恢复 follow-up；`lastAssistantMessage` shape；真实持久化的子会话是否出现在 Subagents 面板（源码 README 支持，待真机确认）。
4. 用户确认点已按推荐固定：短回复也走 Speaker；Talk 分支在分支模式默认开启；Listener/Speaker 两个角色分支；纯规则不进分支历史；工具运行中仅 steer 下一步；会议主人未点名工作指令默认只记不答；不自动删旧分支。

## 10. 自审指针

见 `docs/review/2026-12-18-visible-call-branches-self-review.md`（v4）。

## 11. 实现落地与验证（2026-12-18，v4 MVP）

已落地代码（与 §6 对应）：
- 新增 `src/turn/branch-protocol.js`、`src/turn/call-branches.js`（及构建后的 `lib/` 对应文件）。
- `src/index.js`：接入 DSH `ctx.get('subagents')`（provider `fork`、`delivery:'caller'`、预留 `childId`）、`subagent/end` 事件、`agent/created` 无工具限制、Listener/Speaker/Talk 分支、W 原文朗读抑制、turn/end 后新拉 Speaker、写回 canonical 隔离、旧隐藏 T lane 分支模式停用、持久 childId registry（`~/.dsh/lysmor-companion/call-branches.json`）、`/voice/status?session=...` 的 `callBranches` 状态。
- `src/turn/addressee.js` 支持 `semanticJudge`；`src/turn/classifier.js`/`say.js` 透传 session/acoustic；分支模式下路由仅保留确定性 stop/backchannel 规则快路径，其余交 Listener 分支。
- `src/config.js` 新增 `callBranches`（默认 `enabled:true`、`provider:'fork'`、超时/置信度/meetingMode/retryStaleOnce/fallbackSpeech；宿主 subagents+fork provider 不可用时自动退回旧路径；`provider` 只允许 fork）；`configMeta` 增加配置项。
- `src/single-brain.js` 白名单新增 B1 Speaker 分支、B2 Talk 分支；测试同步。
- 新增测试：`tests/branch-protocol.test.mjs`、`tests/call-branches.test.mjs`、`tests/call-branch-wiring.test.mjs`。

验证结果（2026-12-18）：`node build.mjs` 成功；`node --test tests/` 共 978 项，977 pass、0 fail、1 skipped；`src`/`lib` 44 个文件 SHA256 零漂移。设计/单测/假 host 验证了首次创建、同 W 版本复用、W 更新新拉且旧分支保留冻结、stale 重试一次、超时 interrupt 不删除、角色协议/白名单/config。

尚未完成的真实宿主运行时探针：需要重载 DSH 插件后在真实音/视频通话中确认 `ctx.get('subagents')` 可用、子代理在 Session 面板 Subagents 区可见、`agent/created` 限制在首步前生效、冷恢复 `sendMessage` 的 `subagent/end` 输出与旧分支手工恢复限制；以及真实浏览器 AudioWorklet 下的分支语义 barge 手感与 Meeting 笔记请求的端到端时延。Meeting 分支只存逐段文本笔记，不做说话人分离/录音文件/会议总结，不能宣称具备这些能力。