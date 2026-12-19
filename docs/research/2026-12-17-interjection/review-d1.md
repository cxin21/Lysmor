# 设计红队审查：通话中插话「两线一闸」方案（review-d1）
> **文档状态：research（调研，非当前规范/非必做需求）** · 主题归口见 [DESIGN-INDEX.md](../../DESIGN-INDEX.md)

> 审查对象：`docs/research/2026-12-17-interjection.md`（762 行）；子调研 `docs/research/2026-12-17-interjection/0{1..4}-*.md`。
> 代码基线：仓库 `dsh-plugin/lysmor-companion/src`（index.js 2996 行 / client.js 2950 行）；宿主解出目录 `C:/Users/Administrator/AppData/Local/Temp/dshx`（`agent-loop`、`api-sess`、`ui-conv`、`ui-chat`、`dsh-agent`、`dsh-session`、`dsh-tools`、`dsh-llm`）。
> 说明：宿主行号以该解出副本为准（文档里的 `dsh-agent-loop`/`dsh-api-session-controller`/`dsh-client-ui-*` 是包名，解出目录名分别是 `agent-loop`/`api-sess`/`ui-conv`/`ui-chat`）；仓库行号以当前工作树为准。
> 方法：把 §4 的每条设计断言对回源码，对失败模式做源码级推导；只列成立且有改法价值的意见，未改任何代码。

## 0. 结论摘要

方向（单线 steer 打底、按需升级第二会话、闸门路由）成立，§1 的多数读码是准的；但**当前稿不能作为最终交付**：一条 blocker（把「不展示」写成已解决，但其实现手段在宿主里不成立）、四条 high（打断语义只做到 step 边界插入、stop/cancel 的记忆后果未处理、steer 在 cancel 后会滞留、T 的四个宿主前提有一半未被证据支持）。

## 1. 需求覆盖逐条核对（红队主项）

| # | 用户原话 | 文档处置 | 实际达成 | 判定 |
|---|---|---|---|---|
| R1 | 不展示工具与思考 | §1.2-2 定义「通话通道不展示 + 转录默认折叠」；P2-2 用 `foldedReplies='final'`+`compact` | 通话窗本来就不显示（client.js:2742-2752）；转录只是「完成后折进展开控件」，过程行仍在、可展开；`foldedReplies` 的说明明确限定为「completed Turn folds its process」，进行中的轮是否可见取决于渲染器（文档 U4 也承认未实测）（ui-chat/src/chat-settings.ts:26-33、client/presentation-policy.ts:27-60） | **不满足（需求被重定义 + 手段不成立）** |
| R2 | 不朗读工具与思考 | §4.1 三级契约 + P0-3 收紧 final 判据 | 现状已基本成立（reasoning 不进处理分支 index.js:675；工具轮 markWorkTurn 整轮静音 635-648）；残余的 700ms 宽限「半句旁白」正是 P0-3 能修的 | 基本满足（补判据即可） |
| R3 | 不进对话流 | §4.1 定义为「不进语音、不进写回、不进 T 上下文」，转录保留作审计 | 语音侧可满足；写回侧现状只取最后一条（index.js:751-766）；但「对话流」在宿主里同时指转录与模型上下文——后两者不可能移除工具调用与 reasoning（agent.ts 把它们写进会话日志） | **部分满足，但需产品确认这个重定义** |
| R4 | 相关插话直接打断并插入当前工作与思考 | §4.3 `work`→`agent.steer`；§4.3.1 明说「不是打断而是插入」 | steer 只在 next-step 被 claim 时生效，不打断正在跑的工具，也**不打断正在流式生成的当前 step**（agent.ts:181-183、290、378-383） | **部分满足（打断被降级为边界插入，且无硬打断选项）** |
| R5 | 无关对话非必要不打断但必须被立即响应 | P0 预录 ack；P1 由 T 实质回应 | P0 的 ack 是「确认」不是「响应」；实质响应完全押在 T 上，而 T 的前提未闭合（见 F5/F6） | **部分（且依赖未验证能力）** |
| R6 | 工作继续而非作废 | I3 + §4.3 `stop`→`cancel({keepInbox:true})` | steer 路径成立；stop 路径中止整轮且不触发 turn-stopping，插件侧该轮**永不写回鱼脑**（见 F3） | **部分（stop 路径有记忆断点）** |

## 2. 发现清单

### F1 [blocker] 「不展示」被改写成「转录折叠」，而折叠手段做不到「不展示」

- **位置**：§0-3、§1.2-2、§4.1（转录列）、P2-2、§5.1-3。
- **问题**：文档一方面承认「不展示」的真实含义应定义为「通话通道不展示 + 转录默认折叠」，另一方面在结论里把它写成已解决。但宿主里 `foldedReplies` 的语义是「**工作步骤收起后**保留哪些助手回复」（ui-chat/src/chat-settings.ts:26-33），它只在轮次**完成并折叠**后生效（`foldCompletedTurns`+`collapseTiming`，client/presentation-policy.ts:27-60、74-92），过程行仍然存在且可点开；且它是全局设置，不是通话态皮肤。也就是说：①进行中的轮、②用户展开、③未完成的轮，三种情况下工具与 reasoning 依旧可见。
- **建议**：二选一并写进文档：①承认这是对需求的降级（「不展示」= 通话窗不展示 + 转录可折叠），需要用户在交付前明确认可，并把 §5.1-3 改成「部分满足 + 需签字」；②真正实现 per-call 隐藏——通话开始时给绑定会话加根类名/CSS 隐藏 process 与 reasoning 行（文档 P2-2 的路线②，必须提升为 P1 并做 DOM 实测），或推动宿主提供 per-session presentation override。同时删掉「零侵入实现就是 foldedReplies='final'+compact」的等价表述。

### F2 [high] R4 的「打断」只做到 step 边界插入，缺「硬打断续跑」这一档

- **位置**：§0-5、§4.3.1、§4.7 放弃建议 1、§5.1-2。
- **问题**：`agent.steer` 只是把消息 append 到 next-step（agent.ts:181-183），生效点在下一个 `preStep` 的 `claim`（agent.ts:290、inbox.ts:201-207）。因此：正在执行的长工具不会被打断；正在**流式生成**的当前 step 也不会被打断，用户说完要等这次生成结束（长回答可能 20–40s）。文档在 §4.3.1 如实写了「不是打断而是插入」，但 §0-5/§5.1 与需求原文并列陈述，读者会以为 R4 已满足。
- **反例/替代（文档未讨论）**：模型流式阶段是**没有工具在跑**的最便宜打断点。`cancel` 会把已产生的 assistant 文本以 `interrupted:true` 落盘（agent.ts:487-501），历史保留，下一轮模型仍看得到「她刚说到哪」，再用 `followup` 带上新指令即可「打断并继续」，代价只是丢掉尚未执行的工具决策。这比「只能等边界」更接近用户原话，也不违反 I1。
- **建议**：把 `work` 拆成软/硬两档：`steer`（默认，边界插入，工具不可打断）与 `interrupt+resume`（仅在模型流式阶段允许，cancel 后立刻 followup「刚才你说到 X，现在改成 Y，继续」）；写清判据（当前是否在工具执行）与代价；并修正 §0/§5 的达成度表述。

### F3 [high] stop=cancel 的记忆断点：「工作作废」说过了头，但「本轮写回」确实丢了

- **位置**：§1.1 三态表、§1.4 P5、§4.3 `stop` 行、§4.9 S3。
- **问题 A（说过了头）**：cancel 后 `turn/end(aborted)` 仍落盘；已发生的 `tool/call`、`tool/result` 和中断的 assistant 文本都在会话历史里（agent.ts:385-414、487-501），下一轮模型仍能看到「她做过什么」。所以「当前轮整个取消 → 工作作废」不准确，真正丢的是「本轮的收尾/后续动作」。
- **问题 B（没说的后果）**：`agent/turn-stopping` 只在成功路径、且 `turnEnds && nextStep.length===0` 时 dispatch（agent.ts:378-382）；abort 走 catch 直接 throw（405），**不会触发**。插件侧的轮次写回完全挂在 turn-stopping 上（index.js:737-798，`isActiveSession` 过滤在 744）。于是用户说「停」之后，这一轮（用户说了什么、她做到哪、为什么停）永远不会进鱼脑；`interruptNote` 只补一句「上一轮只念到 N 秒」（index.js:334-341）。通话场景里这会表现为「她记得自己被打断，但不记得你叫她停」。
- **问题 C（验收不可保证）**：S3 要求「turn 在 1s 内 `turn/end(aborted)`」。cancel 只是 abort 信号（agent.ts:189-199），工具是否及时退出取决于工具是否响应 signal；模型流在每个 chunk 有 `throwIfAborted`（agent.ts:476-480），但工具执行没有统一保证。
- **建议**：①为 aborted turn 增加兜底写回（监听 `turn/end` 的 reason=aborted，从 `ownEvents` 取本轮 user + 最后一次进度 + stop 意图，写一条 `source:'stop'` 记录）；②§1.1/§4.3 把「工作作废」改成「本轮中止，历史保留，但收尾与记忆写回会丢」；③S3 的 1s 改成可测的口径（模型流 ≤1 chunk；工具按是否响应 signal 分档）。

### F4 [high] steer 在 cancel 后会滞留：一条已确认的指令可能静默停在收件箱里

- **位置**：§4.10.2「cancel 清理窗口」、§4.3.4 失败回退、§4.9 S2/S3。
- **问题**：按源码推导——W 运行中，用户说「用 B 文件」→ `steer` 进 next-step；在边界到来前用户又说「停」→ `cancel({keepInbox:true})`；`cancel` 只清 next-step/next-turn 当 `keepInbox` 为假（agent.ts:191），abort 后 `wakeRequested` 没有置位（置位只发生在 abort 阶段收到「唤醒型 send」时，agent.ts:171-174、239-241）。driver 收敛时只在 `wakeRequested && hasPending` 时重启（agent.ts:281），于是 next-step 里的那条指令**无人唤醒**，一直等到用户下一句话（新 followup 开轮，`claim('next-turn')` 先取走全部 next-step，inbox.ts:201-207）才会被消费。而 T 很可能已经说过「好，记下了，这一步完了就按这个来」——承诺落空且无提示。
- **附带**：§4.10.2 让插件自建 `pendingUtterances` 等 idle 再投，属于重复实现：宿主对「abort 期间到达的唤醒输入」已经会自动降级为 next-turn 并 latch（agent.ts:168-175），插件再等 `agent/status=idle` 反而可能挂起（若 W 转入 maintenance，status 长时间是 idle 但语义不同）。
- **建议**：`stop` 分支在 `cancel` 后检查 `inbox.nextStep/nextTurn` 是否非空，非空则补一次 `followup`（或直接 re-steer 一次以触发唤醒）并在 UI 标注「有未执行的插话，已重新排队」；删掉或降级 §4.10.2 的自建清理队列，改为依赖宿主语义 + UI 呈现；新增回归用例「先 steer 后 stop」。

### F5 [high] T 的宿主前提：侧栏隐藏证据不成立，且 side 是 fork 构造而非 header 标签

- **位置**：§4.2.2「T 是什么」、P1-2 验收①、U1/U7。
- **问题**：①文档用 `dsh-api-session-controller/src/list.ts:181-183` + `ConversationSession.tsx:90-92` 证明「宿主规定 side 会话不出现在侧栏」。但 181-183 位于 **`search()`**（会话搜索过滤），`ApiSessionList.list()`（list.ts:110-143）对 `origin` 没有任何过滤；`ConversationSession.tsx:90-91` 是**面包屑**上溯逻辑。真正的侧栏行来源未被取证。P1-2 验收①把它写成「宿主既有规则」，等于把未验证假设当成验收基线。②宿主的 side conversation 是 `fork(at, meta{origin:'side',parentSession})` + `createFromData`（api-sess/src/commands.ts:300-317），会继承父会话前缀、边界钳在 completed prefix，传入 workspace 时还会 `workspace.attachSession(childId)`（327）；而 §4.2.2 提议的 `agents.create` 是**全新会话 + 一个 `origin:'side'` header**（dsh-agent/src/index.ts:67-133）。两者在「继承历史、面包屑、工作区归属、持久化」上都不同，文档把 header 分类说成了运行时构造。
- **建议**：把「宿主既有规则」降级为 [待验证]，并给最小探针（新建后调 `ApiSessionList.list()` 与侧栏 UI 各看一次）；把「T 是 side 会话」改写成「T 是带 `origin:'side'` 标记的独立会话，与宿主 fork 型 side conversation 不同构，需自行处理面包屑/工作区归属/清理」；U1/U7 从「剩余假设」提升为 P1 的**准入条件**。

### F6 [high] T 的回复走不进现有 TTS 管线，改动清单没有覆盖

- **位置**：§4.2.2「回复立刻 TTS」、P1-2 改法、P1-4。
- **问题**：插件所有朗读都先过 `speechGate(sid)`（index.js:591-600），它要求 `store[sid].bound === true` 且 `voiceMode(sid) === 'voice'`。T 是新建的 side 会话，没有 bound 记录、也不会有 voiceMode 项 → `speakStreamFrame` 与轮末朗读都会**静默返回**（index.js:652-658、713-714）。P1-4 只加了 `lane` 字段，没有任何一条改动把 T 接进说话路径；single-brain 的 W4 只解决了「允许她说话」的白名单，不解决「话能不能被播出去」。
- **补充**：理论上可以给 T 登记 `bound:true` + `voiceMode='voice'` 让它通过闸门，而 `isActiveSession` 会因 primary 不等于 T 仍拒绝写回（index.js:148-154）；但这是一类「伪绑定会话」，会牵动 section 分流、deliverToSessions 与状态存储，文档没有设计它，不能当作已解决。
- **建议**：显式增加 T 的语音闸门分支（例如 `talkSessions.has(sid)` 时绕过 bound 检查、lane 固定为 `talk`），并写清它与 bound/W3 的优先级；验收里加一条「T 的回复出现在 `/voice/queue` 且带 lane=talk」，否则 P1 的「≤1.2s 首音」无法成立。

### F7 [medium] 「路由 × T 是否在场」矩阵缺失，§0-5 与 §3.2/§4.2.2 口径不一致

- **位置**：§0-5、§3.2 结论、§4.2.2「P0 没有 T」、§4.3.1 表格、P0-4/P1-2。
- **问题**：§0-5 无条件写「T 在用户插话时立刻接话」；§3.2 与 §4.2.2 才说是「默认单线、必要时升级」；而 §4.3.1 的 `work/stop/newtask` 三行都写「T 的确认」，P0-4 又说 P1 上线后「由 T 接管」。于是有三种互斥读法：T 只在 `talk` 时出现（那 work 的确认仍是预录 ack）、T 在所有路由都出现（那就不是「默认单线」，而是常态双声）、T 只在 W 被占住时出现（那 §4.3.1 的确认句在 W 正常时由谁说是空的）。
- **建议**：加一张二维表（6 条路由 × {P0, W 空闲, W 工具中, W 流式中}），每格写明「谁说首句 / 是否 steer / 是否 cancel / T 是否在场」，再据此改 §0-5 的表述与 §4.0 的架构图（T 画成虚线/可选）。

### F8 [medium] 闸门判定原则可执行性不足：work/note 边界、路由未定时的首句、并发插话顺序

- **位置**：§4.3.1 路由表、§4.3.2 规则层第 4 条、§4.3.3 末段、§4.3.4。
- **问题 A（文档自带的反例）**：`note` 行的例子是「以后别用那个库」。这是一条**约束当前任务后续动作**的祈使句，按 §4.3.1 的第一性判据（会不会改变下一步动作）应判 `work`；但规则层第 4 条「自述性事实/偏好（我…/以后…/记住…）且不含任务指代 → note」会把它判成 `note`。`note` 走 `inject` + 「记下了」，意味着这一轮的选择可能照旧用那个库。同理「别删那个」判 work、「以后别删那个」判 note，边界取决于时间副词而不是语义。
- **问题 B（首句空窗）**：§4.3.3 说分类与 T 的回复并行发起，但没说 route 未定（250ms 内）时 T 的第一句说什么。若说中性句（「嗯，我在」），命中 `stop` 后要再说「好，停了」——两句都出声，且第一句与 `stop` 语义冲突；若等分类，则「≤150ms ack」的目标作废。
- **问题 C（顺序与去重）**：连续两句在 300ms 内到达时，两次分类耗时不同可能让 steer 的落序与说话顺序相反；文档只在 P0-4 做了「同 turn 内 ack 只留最新」，没有对 steer 文本做排序或合并（重复说两遍同一句会进两条 next-step）。
- **建议**：①规则层加优先级：含任务实体/指代的祈使句一律 `work`，「以后/记住」只在无任务指代时降 `note`；把「以后别用那个库」从 note 例子移到 work；②定义 route 未定时的固定中性短语与「命中 stop 后的纠正规则」（例如中性句只说半句、可被覆盖），或接受 250ms 静默；③按 `utteranceId` 单调排序后再投递，并规定同 turn 内语义重复的 steer 合并。

### F9 [medium] `note` 路由的「记下了」没有持久化路径

- **位置**：§4.3.1 `note` 行、§4.2.2「T 不写鱼脑」、§4.10.4。
- **问题**：`agent.inject` 只是把消息放进 next-step（agent.ts:185-187），被 claim 后作为 `user/message` 进入本会话上下文（agent.ts:446-455）；插件轮次写回会跳过 `plugin:` 开头的 source（index.js:755），而设计里 note 的来源正是插件。于是「我对花生过敏」这类偏好：不写鱼脑、不进记忆库，只在本次会话的下一轮上下文里出现一次；如果 W 之后不再开轮，它连模型都没见过。T 回答「记下了」是不成立的承诺。
- **建议**：`note` 要么改走 `work`（进入轮次并被写回，代价是污染工作上下文），要么增加一条显式的记忆写入路径（并同步 single-brain 的发言点登记与测试），要么明确文案改成「这轮记着，通话完我再说一次」并挂到 §4.2.2 的通话摘要注入里。

### F10 [medium] final 的「回溯判定」与「已播文本」不一致：语音里出现过的句子可能不在写回里

- **位置**：§4.1 定义与流式阶段、§4.1 写回段、§4.9 S6。
- **问题**：§4.1 把 final 定义为「一轮中最后一条 assistant 文本」，同时又在流式阶段按 text-delta 直接入队（700ms 宽限，index.js:607、624-633）。一旦后续有 steer 让本轮延长（agent.ts:378-383：nextStep 非空就不结束），先前已经念出的文本就**回溯性地**不再是 final，违反不变量 1「语音里出现的每一句都是 final」；而写回只取最后一条（index.js:751-766），于是「用户听到的」与「她记住自己说过的」不是同一集合。S6 只验收「旁白→工具→final」，没有覆盖「文本→steer→再文本」。
- **建议**：引入「已播即算（provisional final）」：一旦入队并播放，就视为对用户说过的话，轮末写回时把已播句子一并计入（或至少断言「已播文本 ⊆ 写回 assistant」）；同时把不变量 1 改写成「语音里不出现 tool/reasoning/未播 commentary」，避免用「final」这个轮末概念描述流式事实。

### F11 [medium] §1 的读码事实有 4 处需要修正（其中 1 处直接支撑了设计分支）

- **位置**：§1.3 第 3 条、§4.3.4、§4.10.1、§1.1 补充第 3 条、§1.1 三态表。
- **① steer 的可用性（最重要）**：文档写「`mode:'steer'` → `agent.steer`，且仅当 agent 正在运行时可用，否则报 `session/steer-unavailable`（commands.ts:399-400、519-521）」。实际 `prompt()` 的 steer 分支没有任何运行态检查（commands.ts:399-400），空闲时 steer 会静默开新轮；`session/steer-unavailable` 属于另一条 RPC——对 next-turn 排队项执行 `steer` 动作（commands.ts:511-521）。这直接动摇了 §4.3.4「steer 失败 → 退回 followup」的前提。
- **② `expectedTurnId` 在 DSH 不存在**：§2.A1/§4.10.1 的 `expired` 态依赖 `expectedTurnId` 乐观锁，但 `agent.steer` 没有 turn 参数（agent.ts:181-183），宿主也不会因轮次变化拒绝 steer。五态里的 `expired` 只能由插件自己比对 `turn/start` 记录得出，不能写成「宿主的拒绝」。
- **③「绝不丢话」不成立**：§1.1 说 stepDelivery「最多等 30s 并重试，绝不丢话（client.js:2355-2361）」。但 2360 行 30s 超时会 `pendingRef.current=''` 丢弃；2389 行草稿里已有别的字时也会丢弃（提示「语音没有覆盖它」）。只有「输入框忙但空」这一种情况是重试不丢。
- **④ callPhase 不是「只在 ASR 提交那一刻置一次」**：client.js:2309 由播放状态驱动 `speaking/listening`；`thinking` 只在 2416 置。因此「整个工具轮期间它就是『她在想…』」（§1.4 P4）只在「上一句之后没再出过声」时成立，工具轮常常显示「在听你说」。P0-5 的新 workState 必须与播放态合并而不是替换 `callPhase`，否则「她在说」会消失。
- **另**：§1.3 引 `agent.ts:184-186` 说明 followup（实际在 177-179）；§4.2.1 说 claim('next-turn')「先清空 next-step 队列」——是「先 claim 走全部 next-step 再取一条 next-turn」（inbox.ts:201-207），「清空」易被读成丢弃。
- **建议**：按上述逐条改正文与引用；把「steer 失败 → followup」改成「steer 永不因忙闲失败，失败只可能是会话已销毁；`expired` 由插件自算」。

### F12 [medium] 现有单脑契约测试比文档假设更严：P0-1/P1-1 会直接挂测试

- **位置**：P0-1、P1-1、P1-5、P0-6。
- **问题**：`tests/single-brain.test.mjs:64-71` 断言 `.followup(` 在 src 里**只有一处**（deliverToSessions），`:53-58` 断言 `llm.stream(` **只有一处**（代理路由，且必须带 `purpose: pc.purpose`）。设计里 P0-1 新增 `/voice/say` 会引入第二个 `followup(` 调用点；P1-1 让 `router.js` 直接跑分类会引入第二个 `llm.stream(` 调用点——两者都会让 P0-6 的「`node --test tests/*.mjs` 全绿」失败。文档只在 P1-5 提了「SPEAK_SITES 增 W4」，没有覆盖这两条硬断言。
- **建议**：在 P0-1 里明确「新增发言点 W5 = voice/say 入口」并同步 single-brain 的 `SPEAK_SITES` 与 `followup` 唯一性断言（或让 `/voice/say` 复用 `deliverToSessions` 这一条通道）；分类器复用代理路由的 `llm.stream` 调用点（或在测试里把「分类器」列为第二允许点并解释为什么仍是非对话用途）。

### F13 [medium] 未讨论的替代方案与失败模式

- **替代 A（第二会话的另一种实现）**：宿主已有 `subagent` 服务（dshx/subagent 包，带 manager/lifecycle/continuation），它天然有父会话归属与生命周期收口。文档只比较了「agents.create 自建 side」与「不做」，没有比较「用 subagent 承载 T」在清理成本、并发上限、消息路由上的差异（自建 side 每次通话留一条隐藏会话，正是 P1-2 风险里一句带过的清理问题）。
- **替代 B（硬打断）**：见 F2 的 `cancel + followup`，文档把 cancel 一律当「作废」而未评估。
- **失败模式 1（重复 T 实例）**：插件热重载会丢 `talkSessions` 内存态（`agent/pre-step` 钩子里已有同类自愈逻辑 index.js:417-419），第二次调用会再建一个 T；两个 T 同时回答、两条 lane 各说各话。需要幂等键（`boundSession → talkSessionId` 落盘或按 `parentSession` 反查）与「已有则复用」。
- **失败模式 2（T 被压缩）**：T 的上下文由插件每步装配（§4.2.2 四段），但宿主 compaction 仍可能介入；T 被压缩后「通话线契约」会丢，且插件没有重建机制。
- **失败模式 3（T 说错后的纠正）**：§4.5.3 只记「哪句没念完」，没有「已念错的内容怎么更正」的契约（补一句更正？等 W 的 final 覆盖？）。这与 F7 的「两个声音」是同一问题的两面。
- **失败模式 4（T 的落盘与可见性）**：T 的对话正文会进宿主 session log（每次通话一条），而 §4.10.4 只说「插件日志不写对话正文」。需要写明 T 的持久化边界、清理策略与是否会被会话搜索/列表命中（见 F5）。

### F14 [low] 引用与命名小错（影响可追溯性）

- **位置**：P1-2、§4.2.2、P1-5、§4.1/P2-2。
- **问题**：`AgentHandle` 在 `dsh-agent/src/index.ts:193-196`，不是 180-184（180-184 是文档注释开头）；`tools.restrict({allow: []})` 是合法的（`allow !== undefined` 即通过，空 allow = 隐藏全部继承工具，dsh-tools/src/index.ts:278-295），所以「若空 allow 被拒则用 deny 列全部工具名兜底」不需要，别写成可能被拒；`LLM_PURPOSES` 不含 `route` 时 `classifyLlmPurpose` 也会把未知 purpose 归为 `other` 并放行（single-brain.js:16-21），增列 `route` 不是行为前置、只是可观测性；包名 `dsh-client-ui-chat`/`dsh-client-ui-conversation`/`dsh-api-session-controller`/`dsh-agent-loop` 对应解出目录 `ui-chat`/`ui-conv`/`api-sess`/`agent-loop`，建议加一行映射表。
- **建议**：统一行号并加包名映射；把「可能被拒」改成「已确认可用，兜底可删」。

## 3. 抽查核对（§1 读码事实 vs 源码）

### 3.1 与源码一致（抽查 12 处）

| 文档断言 | 源码位置 | 结论 |
|---|---|---|
| composer 的 `submit()` 写死 `submit('queue')` | `ui-conv/src/client/input/facade.ts:196` | ✅ |
| `mode:'queue'` → `agent.followup` | `api-sess/src/commands.ts:399-400`、`agent-loop/src/agent.ts:177-179` | ✅ |
| steer/followup/inject 的 target 与 wakeup | `agent-loop/src/agent.ts:181-187` | ✅ |
| `claim` 先取走全部 next-step，再取一条 next-turn | `agent-loop/src/inbox.ts:201-207` | ✅（「清空」措辞待改） |
| turn 只在 `turnEnds && nextStep.length===0` 时结束并 dispatch turn-stopping | `agent-loop/src/agent.ts:378-383` | ✅ |
| next-step 里 user 源消息显示为 `steering`，其余 `context` | `api-sess/src/state/controller.ts:210-220` | ✅ |
| `markWorkTurn` 遇 tool-call 整轮静音并 cutSpeech | `index.js:635-648` | ✅ |
| reasoning-delta 不进处理分支（只处理 text-delta） | `index.js:671-677` | ✅ |
| 轮末取「本轮最后一条 assistant」入队 | `index.js:706-733` | ✅ |
| 写回只取本轮 user + 最后一条 assistant，且 `isActiveSession` 过滤 | `index.js:737-798`（744、751-766） | ✅ |
| barge-in commit → `/interrupt` → `cancel({keepInbox:true})` | `client.js:2483-2490`、`index.js:2353-2378`（2372） | ✅ |
| VAD 静音 700ms / 最短语音 350ms；barge 500ms suspend + 2s commit | `client.js:2245`、`barge.js:12` | ✅ |

### 3.2 与源码不一致或引用错位（对应 F11/F14）

| 文档断言 | 实际 |
|---|---|
| steer 仅在 running 可用，否则 `session/steer-unavailable`（commands.ts:399-400、519-521） | `prompt()` 的 steer 无运行态检查；519-521 属于 queue 动作 RPC |
| `expectedTurnId` 乐观锁 → `expired` 态 | DSH `steer` 无 turn 参数，宿主不会拒绝过期 steer |
| stepDelivery「绝不丢话」（2355-2361） | 2360（30s 超时）与 2389（草稿非空）都会丢弃 |
| callPhase 只在 ASR 提交时置 thinking，工具轮恒为「她在想…」 | 2309 由播放状态驱动 speaking/listening |
| `AgentHandle` 在 dsh-agent:180-184 | 在 193-196 |
| 侧栏不显示 side 会话（list.ts:181-183） | 那是 `search()` 的过滤；`list()` 不过滤 |
| `foldedReplies='final'+compact` 即「不展示」 | 只在完成轮折叠后生效，过程行仍可展开 |

## 4. 总体判断

**不可作为最终交付**：需先修 blocker（F1：把「不展示」的实现与结论对齐，或取得用户对降级的明确认可）与 4 条 high（F2 打断语义、F3 cancel 的记忆断点、F4 steer 滞留、F5/F6 T 的两个宿主前提），并把 §1 的 4 处事实错误改掉；其余 medium 可在定稿前一并处理。
