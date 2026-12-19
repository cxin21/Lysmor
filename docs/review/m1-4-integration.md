# M1 阶段集成审查（M1-4：gate 规则层 + admission + 接线，对照 §7.1 M1 / §8 S-10..S-16）
> **文档状态：review（审查/验收记录，非规范）** · 主题归口与最终状态见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)

- 审查者：rev-m1-4（独立审查，非作者）
- 审查时间：2026-12-17 15:11–15:23（Asia/Shanghai）
- 审查对象（最终态，lib 已重建）：dsh-plugin/lysmor-companion 的 src/turn/gate.js、src/turn/admission.js、src/turn/say.js、src/index.js、src/config.js、src/client.js、src/shared/events.js、src/barge.js、tests/say-wiring.test.mjs（16 例）等
- 设计依据：docs/research/2026-12-17-system-refactor.md §5.3（含 887–894 宿主契约）、§4.7、§7.1 M1 行、§8 S-10..S-16（1197–1203）与 §8.3 负控（1258–1259）；docs/review/m1-3-wiring.md（上轮 pass + 3 medium M-1/M-2/M-3）；docs/review/v4-progress.md
- 硬约束遵守：未改 src/、tests/、docs/（仅新增本报告）；未提交 git；未改 lib/；临时探针/变异脚本/输出全部在 .out/rev-m1-4/；变异期间对 src/ 的临时改动均从内存备份恢复并逐字节校验 sha256，最终 src/ 与 lib/ 24 个文件逐字节一致（drift 0）。

## 0. 结论

**pass**。M1 可以关账，进入 M2。

- 指定子集 148/148 通过（0 fail / 0 skipped）；全量 288 例：287 pass / 0 fail / 1 skipped（唯一 skip 为既有环境型用例 tests/replay.test.mjs:399「集成：真实会话目录（仅 LYSMOR_SESSION_DIR 时）」，与本卡无关）。
- 审查者独立契约探针 123/123 通过（0 fail，另 8 条 OBS 观测/限制）；全部基于 makeFakeCtx 真 apply src/index.js + 严格假 agent，直接调 say.js/gate/admission/barge 与真实路由 /voice/say、/interrupt、/voice/events(SSE)。
- M-1 / M-2 / M-3 三项上轮 medium 的修复均经独立探针确认生效；2 组必做变异负控全部真红并按 sha 恢复；另补 2 组设计 §8.3 负控（S-11/S-12）也真红并恢复。
- 未发现 blocker / high。存在 3 条 medium（均可在 M2 收敛，其中 1 条为真宿主端到端验证缺口）与 6 条 low；见 §7。M1 是否可关账：**可以**（无必须在 M1 内关的 blocker/high；medium 的处置建议见 §8）。

## 1. 最终快照与测试基线

| 文件 | sha256 | 字节 | 备注 |
|---|---|---:|---|
| src/index.js | c1de814799b6b88022225214134f1e82cce097864a92c675ccd2838ad821756b | 190896 | 含 M-1/M-2/M-3 修复；lib/index.js 同 hash |
| src/turn/say.js | 791aae04dbddad2e2c4993c9f2be63638c4078dc4388427f868280ed3dca2f07 | 13608 | 含 turnBefore/活轮号函数/idle 守卫 |
| src/turn/admission.js | 6e4562c22f9c688d8413ff961d83220ed66b11cb2b41bc1c21f6f47ed196df69 | 28899 | 与上轮审查记录一致（未漂移） |
| src/turn/gate.js | f4dac36373b04ed264c5f75af9ffbcf9ac3ea1078ad6d81c408594ed6635477d | 12546 | — |
| src/client.js | 3f1e7405db328a0e263f7072105c4191973acaf334b8e646d30cb0fba690a403 | 227469 | 未变（与上轮记录一致） |
| src/config.js | 2fbbf622e9e55703eb4df219b89f6758b1cf91b194c39b26e41c063b8690c515 | 33848 | 含 gate.enabled/interrupt.bargeCancels 默认与 BOOL_PATHS |
| src/shared/events.js | 9809fa0836609e08ca8a988552d83d5cd2df5b70529b5480670e95873cf11e32 | 9259 | 未变 |
| src/barge.js | 230017302046fe580ab8ed37e3572d97da84de80fd36d617002638fdb4e82af0 | 2679 | 未变 |

- src/ 与 lib/ 各 24 个文件逐字节相同（审查开始、变异后各核一次，drift=0；lib/turn/say.js 等关键文件与 src 同 hash）。
- 测试文件 hash（本审查未改动）：say-wiring bd60c8d23755efe842eb56392042caad8b97f468fa9422244a985ada5d11ca40（44038 字节，16 例）；admission 701fed36a6dbdbbbfc7cf24f16263af097834132db7860fd09c3b59892b616ed（37 例，与 m1-3 记录同 hash）；turn-gate f511bfec13cc73e7053c5c83aac36b6e94e3af96bd1e0abc3d2155f69f6303c6（33 例）；events 16e8529dac9b8ea632dd81c7eb6899b20db5b7909c5096d21044364c51edd5d9（14 例，与 m1-3 记录同 hash）；events-sse c6bf846b…（8 例）；runtime-apply 1882aacc…（16 例）；interrupt-note 804007f5…（1 例）；barge aaa26b11…（5 例）；config 73eee75a…（11 例）；voice-client 14fad817…（7 例）。

### 1.1 必做命令实跑结果

- 指定子集（task 给的命令）：**tests 148 / pass 148 / fail 0 / cancelled 0 / skipped 0 / todo 0**（约 0.83–0.86s）。
- 全量 node --test tests/：**tests 288 / pass 287 / fail 0 / cancelled 0 / skipped 1 / todo 0**（35.4s）；唯一 skip 为 tests/replay.test.mjs:399（未设 LYSMOR_SESSION_DIR），与 v4-progress M1-3 行所记 288（287 pass / 1 skip）一致。
- 分文件计数（实跑）：say-wiring 16/16、admission 37/37、turn-gate 33/33、events 14/14、events-sse 8/8、runtime-apply 16/16、interrupt-note 1/1、barge 5/5、config 11/11、voice-client 7/7（合计 148）。
- 全量输出与子集输出保存在 .out/rev-m1-4/full-test-output.txt 等；审查结束（变异恢复后）子集复跑 148/148。

## 2. M1-1 / M1-2 / M1-3 汇总

| 任务 | 交付 | 本轮复核 | 状态 |
|---|---|---|---|
| M1-1 gate 规则层（src/turn/gate.js） | 规则 R1 backchannel / R2 stop / R3 work(+L2) / R4 note；R5 talk/newtask 不判交模型；无模型层（M3） | turn-gate 33/33 通过；经 say.js 真实调用（路由响应 source='rule'、why、level 可观测）；独立探针核对「把输出存到 out.txt」→work/rule/L1、「嗯」→backchannel/rule/conf1、「等一下，改成 B」→null（不判 stop/backchannel）、「顺便今天几号」→null（不判 talk） | pass（已关账，未发现新问题） |
| M1-2 admission（src/turn/admission.js） | 六路由→动作/结果；L1/L2/L3；cancel(cause,{keepInbox:true}) 两参；makeUserMessage 四字段+新 id；expired/重投；afterStop 读数组 inbox + per-stop 幂等；REWOKE 消息 | admission 37/37 通过；严格假 agent 对全部真实路由调用零 violation（cancel 恰两参 keepInbox:true；每条 steer/inject/followup/REWAKE 的 id/role/content/source 完整且 id 独立不复用 utteranceId；注入 nextStep/nextTurn 数组模拟宿主）；M-1 expired/重投、M-3 afterStop 实测 | pass（已关账） |
| M1-3 接线（index.js / say.js / config.js / client.js） | /voice/say（405/400/503/200）；gate.enabled 409 GATE_DISABLED；/interrupt 默认不 cancel + 显式 cancel + bargeCancels；turn/start 记轮号；turn/end(aborted/interrupted) 写回 source=stop + afterStop；SSE 事件；client deliverText 优先 /voice/say + 回退；barge commit cancel:false；reportInterrupt | say-wiring 16/16 通过；独立探针覆盖全部 M-1/M-2/M-3 场景与 S-11..S-16；src/lib drift 0；上轮 3 medium 均已复验修复（分别见 §3、§7 残余） | pass（已关账；残余 medium/low 见 §7/§8） |

## 3. M-1 / M-2 / M-3 修复的独立探针结果

探针：.out/rev-m1-4/probe.mjs（审查者自写，直接 import src/turn/*.js、tests/helpers/harness.mjs 的 makeFakeCtx；不改 tests/）；输出 .out/rev-m1-4/probe-output.txt；结果 **SUMMARY checks=123 pass=123 fail=0 obs=8**，exit=0。首次运行有 1 条探针自身断言过严（要求 admission 回执带 turnBefore，而 §3.4 中为可选字段、事件载荷才有），修正断言后重跑全绿；非产品失败。

| 修复项 | 必做判据 | 独立探针实测 | 结论 |
|---|---|---|---|
| M-1（X1 expired） | turnStarted(s,4) 后 say({turnBefore:3}) → admission.result==='expired' 且零 agent 调用；不传 turnBefore → steered；重试重判读活轮号 | 直接 say()：turnStarted('s',4)+say({turnBefore:3}) → result 'expired'、expectedTurn 3、retries 0、scheduled 1、agent.calls=[]；不传 turnBefore → steered、calls=['steer']、expectedTurn 4；scheduled[0]() 轮未变（4）→ calls 仍 []、stats.expiredRetries=1；turnStarted('s',5) 后 scheduled[0]() → steer 恰一次、文本/source kind 正确、id≠utteranceId、violations=[]。路由级：emit turn/start 4 → POST /voice/say body.turnBefore=3 → 200 且 admission.result='expired'、calls=0；~200ms 后轮未变仍 calls=0（stats.expired=2, expiredRetries=1）；另一实例 POST 后 emit turn/start 5 再等 280ms → steer 恰一次；不传 turnBefore → steered、expectedTurn 5 | **通过**（API/服务层；残余见 M1-4-M-1：客户端未传 turnBefore） |
| M-2（回滚开关） | DEFAULTS gate.enabled=true、interrupt.bargeCancels=false；gate.enabled=false → POST /voice/say 409 code GATE_DISABLED 且零调用；/interrupt 无 cancel 默认不 cancel；显式 cancel:true 或 bargeCancels:true 才 cancel 且两参 keepInbox；显式 cancel:false 优先 | DEFAULTS 实测 {gate:{enabled:true}, interrupt:{bargeCancels:false}}；normalizeConfig 把 'false'/'0'/'true' 归一；临时 config.json 写 gate.enabled=false → HTTP 409 {ok:false,code:'GATE_DISABLED',error:'gate disabled'}，sayService.say 调用计数 0、agent.calls 0；/interrupt 无 cancel 字段（默认配置）→ 200 cancelled:false cut:true why='interrupt.bargeCancels=false'、calls=0、cache.played=500、lastInterrupt 已记；显式 cancel:false → cancelled:false、calls=0；显式 cancel:true → cancelled:true、cancel 恰一次 args=[{kind:'user'},{keepInbox:true}]；临时 config bargeCancels:true 下：无 cancel 字段 → cancelled:true、cancel 一次两参 keepInbox；同时显式 cancel:false → cancelled:false、cancel 仍只 1 次；violations=[] | **通过**（开关行为）；残余见 M1-4-M-2：新客户端恒发 cancel:false，bargeCancels:true 只对旧调用者生效 |
| M-3（X9 空闲停幂等） | turn/start→turn/end 后两次「停」（不同 utteranceId）→ 零 cancel、result 'none'、ack '好，停了'、事件照发；新 turn/start 后「停」→ cancel 一次两参 keepInbox；未见过事件的会话仍 cancel | 真路由 + 真 SSE：turn/start(1)→turn/end(completed,1) 后两次 POST /voice/say「停」(u-idle-a/u-idle-b) → 均 200，admission={result:'none',action:'none',why:'idle'}，ack 均「好，停了」，agent.calls=[]；SSE 收到 2 条 utterance/routed（route stop/level L3/rule）+ 2 条 utterance/admitted（result none, route stop, turnBefore 1）；emit turn/start(2) 后「停」(u-active-a) → result 'started'、action 'cancel'、ack「好，停了」、calls=['cancel'] 两参 [{kind:'user'},{keepInbox:true}]、idleSessions 已清；另起未见过任何事件的新会话「停」(u-unseen-1) → result 'started'、cancel 一次两参 keepInbox、idleSessions 不含该会话 | **通过** |

补充观测（OBS，非失败）：
- say() 只把 expectedTurn 传给 admission，未传 turnBefore → admission 回执无 turnBefore 字段（§3.4 可选）；utterance/admitted 事件的 turnBefore 取当前活轮号（见 L-5）。
- client deliverText 请求体仅 {session,text,utteranceId}，不含 turnBefore（见 M1-4-M-1）。

## 4. S-10..S-16 集成对照表

| 场景 | 设计期望（§8.2） | 本轮结果 | 实测证据 / 原因 |
|---|---|---|---|
| S-10 | W 跑 15s bash；「顺便今天几号」→ ≤1.3s 听到回答；W 不中断；W 上下文无这句 | **deferred（M3）** | 任务书明确 T 线在 M2/M3、不在 M1 范围。本轮确认 src/ 无 talk/lane/T 线（grep talkSessions/turn/lane/talk.enabled/modelEnabled=0）；规则层对「顺便今天几号」返回 null（不判 talk）；M1 路由实测退化为默认 work/L1 steer（ack「好，记下了」，agent steer 1 次）——即若无 T 线会进 W 上下文，符合「S-10 需 M3 T 通道」的已知边界。m1-3 审查已把它列为未覆盖/延后 M3；v4-progress 未宣称 S-10 已实现。 |
| S-11 | 「把输出存到 out.txt」（有 digest 命中）→ ≤150ms ack；1s 内 steered；该 turn 不重启；下一步照做 | **实测通过（假宿主）**；真宿主「下一步照做」deferred | 规则层 classifyByRules 命中 work/rule/L1；真路由 POST /voice/say（utteranceId u-s11）→ 200、route work/rule/L1、admission action steer/result steered、ack「好，记下了」，同步耗时实测 0.80ms（≤150ms）；agent.calls 仅 ['steer']（无 cancel）；currentTurn 仍 1（未重启 turn）；steer 消息 {id:'u-…',role:'user',content:[{type:'text',text:'把输出存到 out.txt'}],source:{kind:'plugin:dsh-lysmor-companion'}}，id≠utteranceId，进入宿主 nextStep 数组 1 条；violations=[]；SSE routed(work/rule/L1/latencyMs 数值)+admitted(steered,turnBefore 1) 且不含用户正文。真宿主消费/下一步照做未跑（deferred 真机复核）。 |
| S-12 | 「停」→ ≤150ms「好，停了」；1s 内 turn/end(aborted)；30s 内 source=stop 写回 | **实测通过** | 真路由：ack「好，停了」、admission started/cancel、cancel 恰一次两参 keepInbox，同步耗时 0.95ms；emit turn/end(aborted, turn 1) 后 30ms 轮询读取 outbox：恰 1 条 {sid,turn:1,source:'stop',user:'中止轮用户',assistant:'中止轮助手'}，写回实测 44ms（≪30s）；turn/end(interrupted, turn 2) 同样写回 1 条 source='stop'、user/assistant 正确；重复同 turn/end(aborted) 不双写（仍 1 条）；口径：aborted 1/1 + interrupted 1/1（限 active bound 会话，沿用 isActiveSession 门控）。 |
| S-13 | 她朗读 final 时打断说「等一下，改成 B」→ 停播；不 cancel；L2 或 L1；「等一下」不判 stop | **实测通过（逻辑/路由+客户端静态+动态）**；真音频停播 deferred | 规则层「等一下，改成 B」→ null（route 非 stop 非 backchannel）；真路由在 assistant-stream end（streaming=false，朗读 final 非生成）时说该句 → route work/source default/level L1、admission steer/steered、calls 仅 ['steer']、无 cancel；/interrupt cancel:false → 200 cancelled:false cut:true，零 cancel 调用，cache.played=500、lastInterrupt 已记；L2 仅当 streaming=true 且 toolRunning=false（实测「继续 out.txt」→ level L2、action cancelThenFollowup、cancel 两参 keepInbox + followup）；tool/call 置 toolRunning=true 后同句降 L1 steer（不新增 cancel）；流式 end 后回 L1；客户端 barge commit 非注释代码唯一调用 reportInterrupt(sid, ms, { cancel: false })（动态 reportInterrupt 探针确认 body.cancel=false）。真音频/浏览器播放停播未跑（deferred 真机）。 |
| S-14 | 先 say「用 B」再 2s 后「停」→ 5s 内被消费，或 UI 明示已重新排队 | **实测通过（假宿主）**；真宿主 5s 消费 deferred | 真路由：「用 B」→ route work(default)/L1 steer/steered，calls=['steer']，消息入宿主 nextStep（1 条）；等 2s 后「停」(u-s14-stop) → admission started、ack「好，停了」，调用顺序 steer→cancel→followup：cancel 两参 keepInbox，nextStep 仍保留 1 条；say.js 即时 afterStop 读数组 inbox → followup(REWAKE_MESSAGE「继续：刚才的插话还在队列里，按它说的做。」) 恰一次，消息 {id 独立,role:'user',content:[{type:'text',text:REWAKE}],source:{kind:plugin:dsh-lysmor-companion}} 入 nextTurn；admission.rewoke={rewoke:true,pending:{nextStep:1,nextTurn:0}}；stats.rewokes=1；随后同 turn 的 turn/end(aborted) 被 per-stop 闩挡住，followup 仍 1、sayDiag.afterStopCalled=1；violations=[]。真宿主 wake latch 消费时序未跑（deferred 真机复核）。 |
| S-15 | 300ms 内「用 A」「不对，用 B」（不同 utteranceId）→ 落序正确（B 在后）；不重复 steer | **部分通过（顺序到达）；X3 排序/语义合并未实现（medium M1-4-M-3）** | say.js：未 await 时副作用已执行（callsBeforeAwait=1，无内部 await）；同 tick 两次 say()（u-a,u-b）→ 两次 steer、文本顺序 ['用 A','不对，用 B']、result 均 steered、消息 id 互异不复用 utteranceId；路由顺序两次请求在 1.34ms 内（≤300ms）→ 顺序 A 后 B、均 steered；同 utteranceId 重发 → duplicate、不新增 steer；violations=[]。限制实测：不同 utteranceId 两句都 steer（无同轮语义重复合并）；若请求乱序到达（先 B 后 A），服务端按到达顺序先 steer B 再 steer A——无 utteranceId/t0 排序或 300ms 合并；设计 §4.7 X3「按 utterance.id/t0 排序；同轮语义重复合并；丢弃后到且完全重复的」未实现，仅同 id TTL 去重。 |
| S-16 | 她朗读中只说「嗯」→ backchannel：只 duck 不打断 | **实测通过** | 规则层「嗯」→ backchannel/rule/conf1；真路由 POST /voice/say「嗯」→ 200 route backchannel、admission action none/result none/delivery none、ack null、agent.calls=0；SSE routed(backchannel)+admitted(none)；客户端 BARGE 常量实测 {minVoiceMs:500,resumeMs:2000,warmupMs:3000,backchannelMs:400} 与 src/barge.js BARGE_DEFAULTS 一致（未变）；barge 状态机实测：300ms 短促 voiced → duck →（150ms 后帧 null）→ 300ms 静音帧 resume reason 'backchannel'，state 回 idle，不 commit；若持续 2s 才 suspend→commit（commit 不在 backchannel 路径）。 |

## 5. 独立探针（摘要）

- 脚本：.out/rev-m1-4/probe.mjs（约 63KB，自写；不依赖作者测试断言；用 tests/helpers/harness.mjs 的 makeFakeCtx 真 apply src/index.js + 严格假 agent；真路由 /voice/say、/interrupt、/voice/events SSE；直接 import src/turn/say.js、gate.js、admission.js、barge.js；客户端部分从 src/client.js 动态提取真实 stopDelivery/stepDelivery/deliverText/reportInterrupt 函数在沙箱执行）。
- 输出：.out/rev-m1-4/probe-output.txt；末尾 SUMMARY checks=123 pass=123 fail=0 obs=8；exit=0。
- 覆盖：M-1（直接 say + 路由 + 真实 200ms 重试调度）、M-2（默认值/归一/409/中断 4 种组合）、M-3（直接/路由/SSE/新 turn/未见会话）、S-11/S-12/S-13/S-14/S-15/S-16、S-10 观测、客户端 deliverText 成功 + 6 类失败回退（409 GATE_DISABLED、404、网络 reject、fetch 同步 throw、HTTP 200 但 ok:false、HTTP 200 非 JSON）与 reportInterrupt/barge 静态+动态、接线/死代码检查。
- 严格假 agent 契约校验零违规（全部场景）：cancel 必须恰两参且第二参 keepInbox:true（否则抛错并清空 inbox 模拟宿主）；steer/inject/followup 消息必须有字符串 id、role='user'、非空 text content、source.kind；同 id 二次入队抛错；同时把 steer/inject 入 nextStep、followup 入 nextTurn，用于 S-14 滞留/补唤醒。

## 6. 变异负控（真做、真跑、逐组从内存备份恢复并校验 sha256）

脚本：.out/rev-m1-4/mutate.mjs（必做 a/b）、.out/rev-m1-4/mutate-extra.mjs（补充 c/d）；结果：mutation-results.json、mutation-extra-results.json、mutation-output.txt、mutation-extra-output.txt。lib/ 未改；测试未改。

| 组 | 变异（文件） | 基线 sha256 → 变异 sha256 | 跑的测试 | tests / pass / fail | 变红用例 | 恢复校验 |
|---|---|---|---|---|---|---|
| **a（必做）** | src/turn/say.js：idle 守卫 if (routeInfo.route === 'stop' && idle) 改为 if (false && routeInfo.route === 'stop' && idle)（守卫失效） | 791aae04dbddad2e2c4993c9f2be63638c4078dc4388427f868280ed3dca2f07 → 7c2e627de52af294d86b706871e86c52c5a80f4f64e6f7ac02f828495877643b | tests/say-wiring.test.mjs | 16 / 14 / **2** | 「M-3 X9：workState.idle=true 时 stop 不调 admission/agent（result none/why idle/ack 好，停了），照常发布事件」；「M-3 X9 路由：turn/end(completed) 后 idle 的“停”零 cancel（none/好，停了）；再发仍零；turn/start 后恢复 cancel 一次」 | 回 791aae04… ✅ matchesBaseline=true；复跑 16/16 |
| **b（必做）** | src/index.js：/interrupt 的 wantCancel 改回 const wantCancel = body.cancel !== false（只看 body.cancel，忽略 bargeCancels 默认） | c1de814799b6b88022225214134f1e82cce097864a92c675ccd2838ad821756b → 2d3419e7de446c540513bfc8d8f445aa8c0373d1969b5944f70d57913d47b357 | tests/say-wiring.test.mjs | 16 / 15 / **1** | 「路由 /voice/say：405/400/503/200；stop→cancel(两参 keepInbox)、work→steer(UserMessage 带 source)、“嗯”→零调用；/interrupt cancel:false 不 cancel」（其中断言默认无 cancel 字段 cancelled:false 且不新增 cancel） | 回 c1de8147… ✅ matchesBaseline=true；复跑 16/16 |
| c（补充，设计 §8.3 S-11 负控） | src/turn/admission.js：action steer 分支 call('steer', msg) 改为 call('followup', msg) | 6e4562c22f9c688d8413ff961d83220ed66b11cb2b41bc1c21f6f47ed196df69 → 8b897e5b53f48e01d8166f88ab13f98f19400ba69072d1f30aa2f444d3806b6a | tests/say-wiring.test.mjs + tests/admission.test.mjs | 53 / 37 / **16** | 含「say.js：六路由…」「S-11 路由 /voice/say…」「五态·steered：work L1 → 只调一次 steer…」等 16 例 | 回 6e4562c2… ✅ matchesBaseline=true |
| d（补充，设计 §8.3 S-12 负控） | src/index.js：handleAbortedTurn 的 writebackTurn({...,source:'stop'}) 调用替换为 const p = null（去掉 aborted 写回） | c1de814799b6b88022225214134f1e82cce097864a92c675ccd2838ad821756b → e919357a9178d78212dc608b4967d18d55a12d12e535332f053b3b5bf082e9a8 | tests/say-wiring.test.mjs | 16 / 15 / **1** | 「中止轮写回：turn/end(aborted) 补写 outbox source=stop；重复 turn/end 与 turn-stopping 已写过的 turn 均不双写」 | 回 c1de8147… ✅ matchesBaseline=true |

- 必做 a/b 均按要求变红，无缺口。
- b 的精确说明：套件确实变红，但变红的是包含 M-2 默认「无 cancel 字段不 cancel」断言的通用路由测试；单看名为「M-2 interrupt.bargeCancels=true…」的用例，它在变异下仍绿（它只覆盖 bargeCancels:true 与显式 cancel:false，未覆盖默认配置）。M-2 默认行为目前由路由测试守护，建议后续把默认断言拆成独立命名 M-2 用例（低，测试归属问题，不阻塞）。
- 恢复后最终核验：src/ 关键 8 文件 sha 均与基线一致；src/↔lib/ 24 文件 drift=0；say-wiring 16/16、必做子集 148/148 复跑通过。

## 7. 跨模块 / 遗留检查

### 7.1 未接线 / 半接线（无死代码）
- gate：index.js → say.js 的 gate.classifyByRules 在真实 /voice/say 路径执行；实测规则命中句返回 source='rule'、why、level（gate 的 R1/R2/R3 均经路由观测）；规则未命中返回 null 后的默认 work/L1 也经路由观测。
- admission：say.js 的 admissionFor() 创建 createAdmission 并调 admit()/afterStop()/stats()；真实路由触发 steer/cancel/followup/inject 动作与回执；真实 turn/end(aborted/interrupted) 触发 index 的 sayService.afterStop。无悬空导出：createSayService、ackFor、REWAKE_MESSAGE、ROUTES 等均有生产或测试消费。
- 回退路径确实存在：客户端 deliverText 在 HTTP 非 ok（覆盖 409/404）、!d.ok（200 ok:false）、JSON 解析失败、网络 reject、fetch 同步 throw 时均进入 fallback() → 重置 pendingRef/deliverRef → setInterval(stepDelivery,200)+立即 stepDelivery() → 旧输入框 insertText/submit 路径；动态提取真实函数实测 6 类失败都完成「insertText 写入 + 第二轮 submit + 宿主清草稿后清 pending/停轮询」，成功路径 markMsg(ack)、清 pending、不写草稿/不 submit。
- 客户端 /voice/say 调用带 session（sid）、text、utteranceId（u-<Date.now>-<rand>，两句不同 id）；但 **不带 turnBefore**（见 M1-4-M-1）。
- 已知范围边界：规则层不产出 talk/newtask（仅测试注入 gate 覆盖），属 M3 模型层；note 的 call-note 记忆持久化属 M4（m1-3 L-6 延续）；无独立 turn/interrupt-policy.js（m1-3 L-7 延续）。

### 7.2 设计对照：§7.1 M1 开关与回滚
- **gate.enabled**：默认 true；置 false 后 /voice/say 在进 say/gate/admission 前早退 409 GATE_DISABLED，零 say/agent 调用；客户端收到 409 走回退旧输入框提交路径（实测）。→ 「关回 queue+submit」在语音投递入口成立（多一次 409 往返）。
- **interrupt.bargeCancels=false**：默认 false；/interrupt 无 cancel 字段不 cancel（实测 cancelled:false，零调用），显式 cancel:true 或配 bargeCancels:true 才 cancel 且两参 keepInbox。→ 新默认行为成立。
- **回滚的缺口（M1-4-M-2）**：新客户端 barge commit 恒发 cancel:false（reportInterrupt 动态实测 body.cancel=false），而 /interrupt 规定显式 cancel:false 优先于 bargeCancels:true（实测：配置 bargeCancels:true + body.cancel:false → cancelled:false）。因此把 interrupt.bargeCancels 置 true **不能**让已更新客户端恢复旧「barge 即 cancel」；只对不带 cancel 字段的旧调用者（旧缓存 bundle）生效。真正回滚 barge 仍需同时回退客户端（或加客户端可读的开关）。§7.1「开关关回 queue + barge cancel 旧行为」仅部分成立。
- **中止轮写回口径**：aborted 与 interrupted 的 turn/end 都走 handleAbortedTurn → writebackTurn source='stop' 写 outbox（各 1/1 实测），同 turn 重复/与 turn-stopping 已写轮次不双写；写回范围沿用 isActiveSession(sid,store)（active bound 会话），inactive 跳过属既有写回门控，不是回归。写回在 turn/end 后 44ms 内落盘（≪30s）；无 aborted 兜底时写回用例红（变异 d）。
- **真实宿主端到端（M1-4-M-4，deferred）**：全部结论基于 makeFakeCtx + 严格假 agent；未起真实 DSH 会话跑真实 ASR/TTS/播放/真实 abort/wakeDriver 时序。S-11「下一步照做」、S-13 真音频停播、S-14 真宿主 5s 内消费需真机/回放复核（m1-3 已列同类未覆盖）。

### 7.3 既有测试是否被改松（回归审视）
- 未发现 M1 相关测试被改松：admission.test（701fed36…，37 例）与 events.test（16e8529d…，14 例）与 m1-3 审查记录逐字节一致；events-sse.test、turn-gate.test、config.test、barge.test、interrupt-note.test、voice-client.test 的文件 hash 在本轮未被改动（任务硬约束下本审查未写 tests/）。say-wiring.test 由 9 例扩到 16 例（44,038 字节，bd60c8d2…），新增 7 例分别覆盖 M-1/M-2/M-3（直接与路由）；旧 9 例断言未被削弱（六路由、宿主契约、事件载荷、中止写回、滞留补唤醒、客户端静态均保留）。
- interrupt-note.test.mjs 仍 1 例有效：POST /interrupt {session,played_ms:4200}（无 agents 服务）→ 200、played_ms=4200、lastInterrupt 有记录、interruptNote 只出一次「【上一轮只念到 4.2 秒】…」；在默认 bargeCancels=false 下语义仍成立（无 cancel 不影响 played/note 路径）。
- barge.test.mjs 5/5：门限常量与 client.js 比对、duck/backchannel/suspend/commit 断言未放宽；并新增（上轮已有）客户端 barge 断言在 say-wiring。
- runtime-apply.test.mjs 与 git 索引的差异（E-17/E-19/P0-4/P0-5 等）属更早的 P0 工作，不是 M1-3 放松断言；其中 P0-8 /interrupt 测试断言无 agents 时 cancelled:false，与新默认兼容（16/16 通过）。
- 发现两处测试卫生问题（不阻塞，见 L-1/L-2）：① tests/voice-client.test.mjs:42 的 assert.ok(vad.includes('reportInterrupt(sid, ms)')) 目前仅由 src/client.js:2518 的注释「旧调用 reportInterrupt(sid, ms)…」满足；真实调用已改为 reportInterrupt(sid, ms, { cancel: false })，strip 注释后该断言为 false。该测试文件 hash 14fad817…（7 例）与上轮一致，非本次改松，但该断言已无行为校验力；有效校验在 say-wiring 的「客户端：deliverText…」与独立探针（非注释代码唯一调用带 cancel:false）。② tests/say-wiring.test.mjs:306、624 行是字面量 +test(…（前导 + 为补丁残留）；JS 一元 + 仍执行 test()，实测两例均运行通过（full output ok 262 / ok 268），16 例计数正确，仅影响可读性。

### 7.4 文档（v4-progress 台账）一致性
- 一致：M1-1 turn-gate 33/33；全量 288（287 pass / 1 skip）；M1-3 行「3 medium 已修并复跑」与「lead 修 §3.7 载荷/events result 枚举/宿主 inbox 数组形状」与本轮代码和测试一致；M1-4 行「审查中」与本轮相符（待 lead 更新）。
- 需注意/更新：M1-2 行「36/36」是 M1-2 关账时快照，当前 admission 为 37/37（M1-3 增 1 例）；M1-3 行「M-1：…expired 可达」只在服务端 API/服务层成立，真实客户端未传 turnBefore（见 M1-4-M-1），建议台账补一句残余；M1-3 行未记 say-wiring 现为 16 例及 M-1/M-2/M-3 的新增用例数；M1-4 关账后应把 M1-4 行结论改为 pass 并登记本报告。

## 8. 问题清单

**Blocker：无。High：无。**

| ID | 级别 | 问题 | 证据 / 影响 | 建议与去向 |
|---|---|---|---|---|
| M1-4-M-1 | medium | M-1 的 X1 expired 仅在服务端 API/服务层可达；真实语音链路客户端 deliverText 不传 turnBefore | 独立探针动态提取 deliverText：请求体仅 {session,text,utteranceId}（OBS 记录）；客户端 ASR onstop → deliverText 生成 utteranceId 时无语音起点轮号；因此真实语音入口 expectedTurn 恒等于 admit 时活轮号，X1 过期判定实际仍不触发（保守 steer 不丢指令，无数据损坏）。服务端已支持 body.turnBefore 数值与重试读活轮号（探针通过） | 带入 M2/M3：在语音起点/ASR 请求时记录 expectedTurn 并随 /voice/say 传 turnBefore（或服务端按 utterance 起点快照轮号）；补真实客户端路径的 expired 用例 |
| M1-4-M-2 | medium | §7.1 回滚开关的 barge 部分不完整：新客户端恒发 cancel:false，bargeCancels:true 无法让新客户端恢复旧 barge-cancel；只对不带 cancel 字段的旧调用者生效 | 探针：bargeCancels:true + 无 cancel 字段 → cancel；bargeCancels:true + 显式 cancel:false → 不 cancel；客户端 reportInterrupt 动态：opts.cancel:false → body.cancel=false（barge commit）。gate.enabled=false 的语音回退（409→旧输入框提交）已实测成立。影响：运维无法仅靠配置回滚已更新客户端的 barge 行为，需同时回退客户端 | 带入 M2：提供完整的 barge 回滚路径（如客户端读配置/新开关/版本回退说明写入台账），或在设计中明确「barge 回滚=回退插件版本」；补一个覆盖新客户端 cancel:false 与 bargeCancels:true 的回滚验收用例 |
| M1-4-M-3 | medium | S-15 / §4.7 X3 未完整实现：无「按 utterance.id/t0 排序；同轮语义重复合并；丢弃后到且完全重复的」，仅同 utteranceId TTL 去重 | 探针：顺序到达（同 tick say 与路由 1.34ms 内）两次 steer 顺序 A→B、内容正确；但不同 utteranceId 的「用 A」「不对，用 B」两次都 steer（无合并）；若先 B 后 A 到达则 steer 顺序 B→A（无重排）。设计 X3 的排序/合并未覆盖；常规单客户端顺序到达时落序正确且不重复同句 | 带入 M2：如需满足 X3 全量，补 utteranceId/t0 排序与同轮语义合并（或缩减设计口径并登记偏离）；S-15 当前标记「部分通过（顺序到达）」 |
| M1-4-M-4 | medium（验证缺口，deferred） | 真实宿主端到端未跑：全部基于 makeFakeCtx + 严格假 agent；真实 DSH 会话的 ASR/TTS/播放/真实 abort 与 wakeDriver 时序未验证 | S-11「下一步照做」、S-13 真音频停播、S-14 真宿主 5s 内被消费/重新排队只在逻辑层+假宿主证实；m1-3 也列为未覆盖。真实宿主 cancel 同步 void/inbox 数组/wake latch 契约已读源码确认 | 带入 M2 前/并行：用真实 DSH 会话做 S-11/S-12/S-13/S-14/S-16 手工或自动化回放留档；在此之前把上述子项标 deferred |
| M1-4-L-1 | low | 旧测试 tests/voice-client.test.mjs:42 对 reportInterrupt(sid, ms) 的包含断言仅被注释满足（代码已换成 cancel:false 新签名；strip 注释后 false） | 探针 OBS：原 slice includes=true、去注释后=false；该测试 7 例仍全绿但该断言失去校验力；有效断言在 say-wiring 客户端测试与独立探针（非注释唯一调用带 {cancel:false}） | 测试卫生：改为断言真实新调用/去注释后再 includes；不阻塞（本审查未改 tests/） |
| M1-4-L-2 | low | tests/say-wiring.test.mjs:306、624 行为字面量 +test(…（补丁前导 + 残留） | 实测两例仍注册并通过（full output ok 262/ok 268），16 例计数正确；纯可读性/工具格式化问题 | 清理为 test(…；不阻塞 |
| M1-4-L-3 | low | M-1 路由只接受 number 类型 turnBefore（字符串 '3' 被忽略回落当前轮） | say-wiring「M-1 路由」断言字符串不生效；本轮无客户端发字符串，但未来调用方若传字符串会静默降级为「当前轮」（不 expired） | 文档化或兼容数值字符串；不阻塞 |
| M1-4-L-4 | low | v4-progress 台账细节滞后（M1-2 36/36 为历史快照，当前 admission 37；M1-3「expired 可达」仅 API 层；未记 say-wiring 16 例与 M-1..M-3 新用例；M1-4 行待更新） | 本轮实跑计数与代码/探针；台账是审查/进度依据，建议收口时同步 | lead 关账时更新 v4-progress（本审查按约束未改该文件） |
| M1-4-L-5 | low | admission 回执无 turnBefore 字段（say.js 只传 expectedTurn）；utterance/admitted 事件的 turnBefore 取当前活轮号而非调用方传入的起点轮号 | §3.4 中 AdmissionResult.turnBefore 为可选，故兼容；但同一概念「起点轮号」在回执(expectedTurn)与事件(turnBefore=当前轮)命名/取值不一致，易误读 | M2 对齐字段语义或在文档注明；不阻塞 |
| M1-4-L-6 | low | 上轮遗留范围项延续：无独立 turn/interrupt-policy.js（三档在 gate/admission/client reportInterrupt）；规则层不判 talk/newtask（M3 模型层）；note 的 call-note 记忆持久化在 M4 | 与 m1-3 审查 L-6/L-7、设计 §5.7/§7.1 M3/M4 一致，本轮无新增回归 | 按原计划带入 M3/M4；不阻塞 |

## 9. M1 遗留到 M2 的清单

必须/建议带入 M2 跟踪（均非 M1 blocker/high）：
1. **M1-4-M-1**：客户端语音链路补 turnBefore（语音起点/ASR 起点轮号采集 → /voice/say body.turnBefore），让 X1 expired 在真实入口可达；补客户端路径测试（含轮已翻/未翻重判）。
2. **M1-4-M-2**：补齐 barge 回滚路径（新客户端恒 cancel:false 与 bargeCancels:true 的冲突）；明确回滚操作手册；补回滚验收用例。
3. **M1-4-M-3 / S-15**：按 §4.7 X3 补 utteranceId/t0 排序与同轮语义合并（或登记设计口径偏离）；S-15 目前只能记「顺序到达通过、乱序/语义合并未实现」。
4. **M1-4-M-4（deferred）**：真实宿主/真实音频回放复核 S-11 下一步照做、S-12 真机 30s 时序、S-13 真播放停播、S-14 真宿主 5s 消费/重新排队、S-16 真麦克风 duck；可用 tests/replay 或真机会话。
5. **S-10（deferred 至 M3）**：T 线（turn/lane）、模型层路由（talk/newtask）、TTS 闸门、compaction 安全、长工具后台化提示——M1 未实现、未宣称实现；S-10 验收留 M3。
6. **L 项**：voice-client.test 旧断言改真实新签名（L-1）；清理 +test( 残留（L-2）；M-1 turnBefore 类型文档（L-3）；lead 更新 v4-progress 台账（L-4）；对齐 admission 回执 turnBefore/expectedTurn 语义（L-5）；独立 interrupt-policy/call-note/规则 talk-newtask 按 M3/M4 计划（L-6）。

## 10. 过程与产物

- 未改 src/、tests/、docs/（仅新增 docs/review/m1-4-integration.md）；未提交 git；lib/ 未改。
- 临时产物（均在 .out/rev-m1-4/，属审查工作产物，不属源码）：probe.mjs（独立探针）、probe-output.txt（SUMMARY checks=123 pass=123 fail=0 obs=8）、mutate.mjs / mutation-results.json / mutation-output.txt（必做变异 a/b）、mutate-extra.mjs / mutation-extra-results.json / mutation-extra-output.txt（补充 c/d）、full-test-output.txt（全量 288 测试输出）。
- 修复期间未遇到作者并发改动：审查开始、探针后、变异后三次取 hash 均一致；变异前向主控侧无交叉修改（本轮仅本审查改 src 临时变异并即时恢复）。
