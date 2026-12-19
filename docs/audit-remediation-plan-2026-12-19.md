# Lysmor 审计整改登记与目标方案（2026-12-19）

> 状态更新（2026-12-19）：E1–E16 已按本方案落地并通过自动测试；最终 `node build.mjs`、独立复核与真实验收由主代理执行。逐项结果、证据与残余风险见 §5。

> 状态：实现完成（2026-12-19，E1–E16 已落地并通过自动测试；主代理最终 `node build.mjs`/独立复核与真实验收待办）。来源：全量审计报告（P1×6、P2×7、P3×4），以及审计复核时确认的“能力宣称与运行时不一致”。
> 本文件先登记问题项与选定的最优方案，再作为整改验收契约；**不记录评分**。

## 0. 执行原则

- 不用“最小补丁”掩盖根因：默认值、生命周期、双运行时、客户端自证、包装文案散落等结构性原因必须一起修。
- 测试是验收证据，不是障碍：不得为了让测试通过而删除/放宽既有约束；改动契约时同步改测试并说明原因。
- 交付需同时更新源码、构建产物（`lib/`）、测试与设计/状态文档；验收以真实命令输出为准。
- 工作流：登记问题 → 方案评审 → 子代理实现 → 主代理复核 diff / 跑全量测试 / 构建检查 → 文档同步 → 记录交付。
- 审查与实现分离：主代理不写业务实现；子代理不得自己批准/合并自己的任务，须报告改动与验证输出。

## 1. 问题项与处理方案

| ID | 级别 | 问题（证据） | 根因 | 最优处理方案 | 验收 |
| --- | --- | --- | --- | --- | --- |
| E1 | P1 | 默认 `exposure.scopeEnforcement='legacy'` 使未绑定会话可见可调 21 个插件工具（config.js:102、policy.js:19-25,45-57） | 默认值保留旧行为，“未绑定零工具”只是 strict 选项 | 默认切到 strict/registry；legacy 仅显式回退；未绑定/talk/branch 零工具，bound/rational 仅各自工具，control 才可见全部管理工具 | 默认配置下 unbound/talk/branch 的允许工具集合为空；显式 legacy 才恢复旧行为；相关单测更新 |
| E2 | P1 | strict 只在 `agent/created` 应用一次，绑定/解绑/理智/通话状态变化后不重算（dsh-tools.js:41-65,131-135） | 策略被当成一次性初始化而非 scope 的函数 | 适配器持有每 agent 的可释放 restriction；导出同步函数；在 `/rational`、绑定/primary/control 变更、通话开始/结束、pre-step 首见等所有状态写入后重算；先释放旧 restriction 再按当前 scope 重算（可扩可收） | 先建后绑可见、先绑后解隐藏、切 rational/talk/control 立即变化；真实 DSH 静态 API 兼容；新增生命周期测试 |
| E3 | P1 | inline Live2D 标记的宿主过滤无效：`agent/assistant-stream` 是 emit/void，返回值被丢弃，原始标记进入 UI 与历史（index.js:2845-2854, runtime-types.ts:392-400） | 把“监听器返回值”误当宿主变换钩子 | 先核实宿主是否存在正式 outbound 变换钩子；若无（当前证据为无），从产品能力/契约/配置/提示词/测试中移除 inlineMarkers，flags 恒 false，删除 `live2d-inline.js` 及相关引用，不留“假过滤”；若存在正式钩子，则只经正式钩子实现并做端到端证明 | 仓库不再有“开启后过滤宿主输出”的虚假能力；无死引用；相关测试改为断言未暴露/不可启用；文档同步 |
| E4 | P1 | voice 环境变量 Key 兜底失效：resolveVoice(cfg) 不传 env（voice.js:127-141,606-609,637-640,777-780；index.js:2419） | 默认参数缺失，测试只覆盖显式注入 env | resolveVoice 默认 env=process.env；所有调用点统一；补仅 env 的 synthesize/stream/transcribe/voiceStatus 测试（无网络请求） | env-only 时 keySource=env、不再报缺少 Key；显式 env 注入仍可测试 |
| E5 | P1 | lifeviz `/api/state` 对任意 Origin 回 `ACAO:*`，gate 仅看回环地址 → 任意网站可读生理/情绪状态（code/lifeviz/server.py:500-511、code/tools/gate.py:66-86、server.py:557 绑 0.0.0.0） | 回环信任缺少浏览器来源校验 + 通配 CORS | `gate.check` 对带 Origin/Sec-Fetch-Site 的请求做同源/同主机校验（回环不是免死金牌）；lifeviz 去掉 `ACAO:*`：无 Origin 不回 CORS 头，浏览器请求只对回环主机 Origin 回显并加 Vary；补真实 HTTP 跨源拒绝测试 | 恶意 Origin GET `/api/state` 被拒且无 `ACAO:*`；同源/本机服务调用正常；其他 gate 页面测试不回归 |
| E6 | P1 | “单一来源”未完成：section/emotion/voice/persona/snapshot/life/memory/social/budget 仍有模型可见文案硬编码 | 迁移只覆盖了工具与部分规则，渲染包装仍散落业务模块 | 将模型可见包装/模板/风格规则集中到 `src/exposure/**`（新增 renderers 或 contexts/rules；业务模块只做数据读取/解析，通过 re-export 保持旧 API）；emotion 的 voiceStyle 与强度指令进 exposure；voice 包装/fallback 进 compileVoicePrompt/manifest；输出文本保持既有契约；加静态 lint 防回流 | exposure 之外不再有模型可见包装/规则/提示片段（白名单仅错误码/数据解析）；golden 输出测试全过；lint 清零 |
| E7 | P2 | animate 2 次上限只计成功入队：dryRun/校验失败不计数，非法 program 可无限重试；attempts Map 旧 turn 不清理（index.js:4036-4063,4050,4465） | 计数放在成功路径，且在验证之后 | 非 dryRun 提交在校验入口即计数；校验失败也消耗；dryRun 保持只读不计；限制检查前移；按 sid 清理旧 turn 条目；提示文案与实际一致 | 非法提交两次后第三次 E_ANIMATE_LIMIT；dryRun 不计；Map 不随 turn 增长；测试覆盖 |
| E8 | P2 | 客户端 mixer 与 Node mixer 双实现，且客户端完全忽略 loop（client.js:4304-4375，live2d-motion.js:99,461,683,987,1044,1083） | 浏览器重写一套运行时，共享只有采样函数 | 抽出一份纯 clip mixer 共享运行时（无 Node 依赖），Node createClipMixer 与浏览器都使用它；浏览器只做应用层（写 Cubism 参数/舞台/ack）；完整支持 loop/steal/fade/restore/事件/过期；build.mjs 注入共享实现；补 Node+客户端一致性测试 | 客户端源码不再有独立采样/完成判定；loop:true 实际循环；单测覆盖 loop/fade/steal/restore；构建注入可用 |
| E9 | P2 | 解绑 primary 会激活所有 bound 会话（call-tools.js:471-476、index.js:256-264、call-tools.js:380-386） | active 判定用“无 primary 则所有 bound”；未重新选举 | 抽出统一 session-state（active 判定/primary 选举）；任意时刻最多一个 bound active；绑定新会话时无 primary 则成为 primary；解绑 primary 时确定性选举下一个 bound 或清空；index 与 call-tools 全部改走同一实现 | 多 bound 解绑 primary 后仅一个 active；sessionUpdate/sessionsList/rational 返回一致；测试覆盖 |
| E10 | P2 | 通话声纹门信任客户端 `addressee` 证据；handleSay 与挂断竞态；originBriefSent 过早置位（index.js:6384-6418、call-hub.js:30-60,335-381） | 客户端自证被当作安全依据；非串行/无取消 | 控制会话门改由服务端使用 voiceToken/侧车核验结果（读清 speaker_service 响应字段）；客户端只传证据引用，不自证 owner/score；无证据时仅走既有的“侧车不可用降级”策略（failClose 配置仍生效）；handleSay 挂断时取消在途 prompt（若宿主 prompt 支持 signal，否则串行化/两次 active 检查并把风险说明）；originBriefSent 在 prompt 成功后才置 true | 伪造 owner=true 但侧车判为旁人时被拒；挂断后不再投递/在途被取消或可证明不投递；prompt 失败后简报可重发；相关测试 |
| E11 | P2 | `lysmor_delegations_list` 串行探测最多 50 任务×2.5s + 子代理，可能挂数分钟（call-tools.js:500-510,546-550,577-580） | 顺序 await + 每条 2.5s 超时 | 有界并发 + 整次总超时；同一轮探测共享总 deadline；保留每条状态语义；必要时把 delegation 记录持久化并通话结束清理；补多任务耗时测试（假时钟/假状态） | 20/50 个慢任务总耗时受总预算约束；结果状态不回归；测试 |
| E12 | P2 | section 空前缀记录为 bound:true，会话后来变 active 不会补 L1（index.js:1985-1995,2163-2168） | sectionMode 只记绑定布尔，不记是否实际发出内容 | sectionMode 记录 emitted/hash/版本；includeL1 以“宿主实际拿到前缀”为准；非 primary→primary 场景补 L1；测试 |
| E13 | P2 | recordInjection entryIds 不能还原 volatile 真实注入：仅 motion ids；assembler 不返回 ids；l2 标题 noAudit；persona 不记（index.js:2108-2111,2181-2183,1989；budget.js:30-46） | 审计元数据只在局部拼装，数据/规则不分层 | assembler 返回 L1/L2 使用的 entryIds；budget render 收集 context ids；legacy buildVolatileText 也收集；appendVolatile 合并 assembler+motion ids；persona 记 data source；noAudit 仅用于已汇总处；测试断言 entryIds 完整 | volatile 记录包含所有实际注入规则/上下文 id；motion 关闭时也不为空；审计测试 |
| E14 | P3 | `live2d/status` `getAllStates().length` 恒 undefined（index.js:6854，live2d-director.js:829-833） | 对象误用数组 length | `Object.keys(getAllStates()).length` 或直接统计 size；测试 | 状态输出有正确数字 |
| E15 | P2/P3 | 死模块/过时文档：presence/expression、presence/lipsync、speech/voiceprint、audio/capture、barge.js 零引用；compileAgentContext 死导出；README 引用已删除 `code/app/obs_overlay.py`；package.json 无 test 脚本 | 功能演进后未清理 | 删除确认无引用的死源码及其测试（或若测试仍依赖则停止并报告）；删除 compileAgentContext；更新 README；package.json 加可运行的 test 脚本（显式测试列表，避免目录发现漏测） | grep 零引用；删除后测试全绿；README 无死链；npm test 可用 |
| E16 | P3 | mixer 杂项：seen Set 只清不裁剪；cancel(undefined) no-op 与注释不符；ParamMouthOpenY 报错文案误导（live2d-motion.js:1044-1090,432 附近） | 边界清理/文档漂移 | 随 E8 共享 mixer 一起修：seen 随完成/过期裁剪；cancel 空参语义统一并测试；修正报错文案；加单测 | 单测覆盖；长跑不增长；错误提示不误导 |

## 2. 最优方案的结构性决定

1. **默认即安全**：strict/registry 成为默认，legacy 仅显式回退并写进文档。策略是 scope 的纯函数，状态变更即重算。
2. **删除而不是伪装**：没有宿主正式钩子的 inline 标记不保留“开关 + 提示词”；一个功能要么端到端通，要么从产品面撤下。
3. **一个运行时**：Clip mixer 只保留一份纯实现，Node 用于校验/干跑/测试，浏览器注入同一实现；禁止客户端复制逻辑。
4. **服务端信任边界**：声纹/说话人判定由服务端凭 voiceToken 向侧车核验；客户端不自证安全属性；控制面写操作在挂断后不可生效。
5. **单一来源是文件边界也是测试边界**：模型可见文本全部位于 `src/exposure/**`（动态数据/错误码除外），并加静态检查防止回流；审计能还原每轮实际注入条目。
6. **状态机集中**：active/primary 会话判定抽到独立纯模块，index/call-tools/routes 共用；不再各写一份布尔表达式。
7. **不以删测试换绿**：所有修复先补/改回归测试再实现；保留既有行为契约的输出测试。

## 3. 工作流与所有权

- 子代理实现、主代理审查与验证；共享文件（index.js/client.js）上的工作按依赖串行，避免并发覆盖。
- 任务拆分：
  1. **T-EXP**：E1、E2、E3、E6、E12、E13、E14（exposure 单一来源、策略生命周期、inline 撤除、审计）。
  2. **T-LIVE2D**：E7、E8、E16（animate 计数、共享 mixer/loop、杂项）——在 T-EXP 之后，避免 index.js 冲突。
  3. **T-CALLVOICE**：E4、E9、E10、E11（voice env、session-state、声纹、delegations）——在 T-LIVE2D 之后处理 index/call-tools；其中 E5 lifeviz Python 可与 T-EXP 并行。
  4. **T-DOCS**：E15 + 全部设计/状态文档同步——依赖前面完成；文档要与最终实现一致。
- 每个实现任务必须：保留/新增回归测试、跑相关测试、报告改动文件+命令+结果+残余风险；不得自行通过“删除失败断言”解决。

## 4. 最终验收命令（主代理复核）

- 插件全量：显式列出 `tests/**/*.test.mjs` 后用真实 Node 跑 `--test --test-force-exit`（目录发现会漏新测试）。
- Python：`py -3 -m unittest discover -s tests -q` 与 `tests_py`。
- 构建：`node build.mjs`，确认 `lib/**` 与 `src/**` 同步且客户端注入共享运行时成功。
- 只读/探针回归：env-only voice、animate 非法重试、lifeviz 跨源 GET、strict scope 生命周期、audit entryIds、loop 播放。
- 最终报告：逐项 E1–E16 状态（修复/合并说明/证据），测试计数，残余风险；写回本文件末尾或独立验证记录。

## 5. 整改结果（2026-12-19 落地记录）

> 汇总角色：docs-fixer（T-DOCS / t7，E15 + 文档同步）。实现由 t1–t6/t9/t10 子代理完成，t9/t10 修复 E9 显式 primary 语义与既有测试夹具；最终构建/复核由主代理执行。以下命令输出均为真实运行结果；不记录评分。

### 5.1 E1–E16 状态一览

| ID | 级别 | 状态 | 关键落地与验证 | 残余风险 |
| --- | --- | --- | --- | --- |
| E1 | P1 | ✅ 已修复 | `config.js` 默认 `registry/strict`、`policy.js` 仅显式 legacy 回退；strict 下 unbound/talk/branch=0、bound/rational=21（17 直接+4 只读 call）、control=26；legacy 全部 26。测试：`design-defaults.test.mjs`、`exposure.test.mjs`、`exposure-lifecycle-wiring.test.mjs`；全量通过 | 真实 DSH 宿主工具可见矩阵/`restrict` 语义未真机验证；可显式 legacy 回退 |
| E2 | P1 | ✅ 已修复 | `adapters/dsh-tools.js` per-agent WeakMap restriction，先 release 再 restrict 重算 allow（跳过 `run_code`、branch 登记、无法枚举退回 guard-only）；`index.js` 在 /lysmor、/rational、绑定/解绑/primary/control/talk/通话起止/pre-step/工具执行后 sync；`exposure-lifecycle-wiring.test.mjs` 覆盖先建后绑/解绑/切 rational/talk/control，全量通过 | 真宿主 `tools.restrict` 枚举与多 restriction 语义未验 |
| E3 | P1 | ✅ 已修复（代码+单测） | 撤除无效 `agent/assistant-stream` 返回过滤；新增 `src/live2d-inline-outbound.js`，经宿主正式 `llm/stream` waterfall 过滤（每 text block index 独立 parser/交错 delta/block-end+finish+abort flush/权威文本重建）；`features.inlineMarkers` 仅请求且钩子安装成功才为真，默认 false；测试 `live2d-inline-outbound.test.mjs`、`live2d-inline-flush.test.mjs`、`exposure-lifecycle-wiring.test.mjs` E3 三组；全量通过 | 真实 DSH 宿主端到端过滤未验收；无 `ctx.on` 宿主开关不生效（非假过滤） |
| E4 | P1 | ✅ 已修复 | `voice.js` `resolveVoice(cfg, env=process.env)`；synthesize/streamSynthesize/transcribe/voiceStatus 默认读 process.env，仅 env Key 时 `keySource='env'` 不再误报缺 Key；测试 `voice-env.test.mjs` 3 条（假 fetch 无网络）+ `voice.test.mjs`；全量通过 | 未发起真实 MiMo 网络请求（仅 Key 解析/请求构造） |
| E5 | P1 | ✅ 已修复 | `code/tools/gate.py` 校验 Host/Origin/Sec-Fetch-Site（拒跨源/Origin:null/跨站/DNS rebinding Host/非法凭据路径）；`code/lifeviz/server.py` `/api/state` 去 `ACAO:*`，恒发 `Vary: Origin`，仅回显回环 Origin；实测 gate 30 tests OK（新增 17）、lifeviz 10 tests OK（真实 HTTP），t3 全量 Python 591 OK、tests_py 35 OK | 监听仍 `0.0.0.0`（LAN 需口令；跨源浏览器读取被拒），不改监听/页面功能 |
| E6 | P1 | ✅ 已修复 | 新增 11 个 `src/exposure/renderers/*` 收编 section/persona/snapshot/life/memory/social/emotion voiceStyle+强度/voice 包装+fallback/budget 标题/talk 包装；业务模块只读/解析并 re-export；manifest 实测 26 tools/63 rules/27 contexts，voice 4 规则进 manifest 由 compileVoicePrompt 编译；`exposure-single-source-lint.test.mjs` 静态防回流/结构/manifest；全量通过 | 真实宿主模型可见输出未逐字比对（golden/输出契约测试通过） |
| E7 | P2 | ✅ 已修复 | 非 dryRun animate 在校验入口计数（失败也消耗）、检查前移、同实例同 turn 最多 2 次 E_ANIMATE_LIMIT、dryRun 只读不计、attempts Map 按 sid/turn 清理并在轮末/生命周期清理、reset 清计数；契约/提示同步；测试 `live2d-animate-attempts.test.mjs`、`live2d-free-motion.test.mjs`、`live2d-contract.test.mjs`；全量通过 | 真宿主 LLM 重试未验；测试缝仅 `LYSMOR_TEST_HOOKS=1` |
| E8 | P2 | ✅ 已修复 | 新增纯 `src/live2d-mixer-core.js`（无 DOM/Node 依赖）；`live2d-motion.js` import+re-export；`build.mjs` 注入 `lib/client.js` 前导 `window.__LYSMOR_SHARED_MIXER__`，client 只做应用层（Cubism 参数/舞台/事件/ack）；支持 loop/steal 120ms/fade/restore/TTL/事件幂等；测试 `live2d-mixer-shared.test.mjs`、`live2d-mixer-parity.test.mjs`（Node vs 注入运行时逐帧一致）、`live2d-shared-sampling.test.mjs`、`live2d-motion.test.mjs`；全量通过 | 未重做真实 Chrome 逐帧/像素复验；parity 依赖 build 产物，主代理最终 build 后复跑；旧预设 `live2dSample` 参数域插值保留并标注 |
| E9 | P2 | ✅ 已修复 | 新增 `src/session-state.js` 唯一纯模块：读取只认显式 `__primary` 不自动选举；control 始终 active 不抢 primary；绑定无主成为 primary、解绑 primary 字典序选举或写 `''`；`/lysmor off` 清 primary；`onCallEnded` 退出 control 若无显式 primary 认领该会话；index /lysmor /rational、call-tools session* 共用 sessionView；测试 `session-state.test.mjs`（重写 4 组）、`exposure-lifecycle-wiring.test.mjs` E9、`cue.test.mjs` 8/8、`runtime-apply.test.mjs` 16/16、20 个既有夹具显式 primary；全量通过 | **迁移风险**：已落盘无显式 `__primary` 的旧 bound 会话不 active，需重新认领或显式 `syncPrimary` 迁移；本轮不自动改用户状态文件。`lib/index.js` 需主代理最终 build 刷新（t9 的 onCallEnded 认领改动） |
| E10 | P2 | ✅ 已修复 | `call-hub.js` `sidecarVoiceprintEvidence`；`/voice/say` 控制分支忽略客户端 owner/score/profileMatched/diarized/wakeWord，只用 voiceToken 调侧车 `/call/utterance`（2500ms）+ 服务端 social owner_id；显式 owner 或 matched/confirmed 且 person_id===owner_id 才放行；matched 非 owner/provisional/acquaintance→other-speaker；unknown→voiceprint-unknown；E_UNKNOWN_TOKEN 视为未确认；无 token/侧车不可用走既有 unavailable 降级，failCloseOnUnavailable 仍生效；客户端只传 voiceToken+片段上下文；handleSay AbortSignal(15s)/挂断 abort/三次 active 校验 E_CALL_ENDED；originBriefSent 仅 prompt 成功且通话仍有效后置位，失败可重发；测试 `call-hub.test.mjs` E10 3 组、`social-call-voice.test.mjs` 3 组、`voice-diarize.test.mjs`、`addressee-wiring.test.mjs`；全量通过 | 真实侧车响应无显式 is_owner，真实 matched 依赖服务端读取同源 social snapshot owner_id；缺失/路径不一致 fail-closed 按旁人拒绝，需确认 `bridge.fishRuntimeDir` 与侧车数据根一致；既有唤醒词/称呼仍允许旁人称呼放行（原设计）；未验真人语音准确率 |
| E11 | P2 | ✅ 已修复 | `call-tools.js` delegations 有界并发默认 8(1..32)、单条 probeTimeoutMs 2500、整轮共享 totalTimeoutMs 4000（含 list/listDescendants/state 探测）、记录 TTL 6h/最多 32 owner、每 owner≤50；`mapLimit` + deadline 共享；`registerCleanup` 在 `onCallEnded` 清理控制会话记录；测试 `call-tools.test.mjs` E11 四组（50 慢任务/总预算/listDescendants 挂起/list 挂起/清理+TTL）；全量通过 | 记录仅进程内内存，不跨宿主重启持久化 |
| E12 | P2 | ✅ 已修复 | `index.js` sectionMode 记 `{bound,emitted,hash,version}`；includeL1 以实际发出前缀 emitted+manifestVersion 为准；`l1InjectedVersion` 跟踪；非 primary 空前缀后变 primary 补 L1；legacy emitted=false 补身份锚；测试 `context-wiring.test.mjs` E12、`section.test.mjs`；全量通过 | 真实宿主 systemPrompt section 调用时序未真机验证 |
| E13 | P2 | ✅ 已修复 | budget/assembler/legacy 全链路收集 entryIds；appendVolatile 合并 assembler+motion ids；persona 记 `ctx.persona.card` 且 section row `source=persona`；noAudit 仅保留已汇总处；审计仅白名单元数据（无正文/preview）；测试 `context-wiring.test.mjs` E13 两组、`context-memory-entries.test.mjs`、`audit-sink-shadow-wiring.test.mjs`；全量通过 | 新增渲染入口需同步加 id 并由测试覆盖 |
| E14 | P3 | ✅ 已修复 | `/live2d/status` `director.stateCount = Object.keys(getAllStates()).length`（真实 0→N，不再 undefined）；测试 `exposure-lifecycle-wiring.test.mjs` E14 用例；全量通过 | 无 |
| E15 | P2/P3 | ✅ 完成（2 项按条款暂留并报告） | 删除 `compileAgentContext`（src+lib）；删除 `src/presence/expression.js`、`src/presence/lipsync.js`、`src/speech/voiceprint.js`（及 lib 副本）与仅测死码的 `tests/voiceprint.test.mjs`（9 条）/presence expression 10 条+lipsync 5 条/m4 两条死预设断言；删 `tests/index.js` voiceprint import；根 README 移除已删 `code/app/obs_overlay.py` OBS 节；新增 `scripts/run-tests.mjs`，`package.json` `test` 脚本显式递归列出 `tests/**/*.test.mjs` 传给 `node --test --test-force-exit`；grep 死引用 0；`node --check` 5 文件 exit 0；聚焦 7 文件 69/69；`npm test` 全量通过 | `src/audio/capture.js` 与 `src/barge.js` 生产零 import，但 live 测试仍依赖其作为客户端内联 WORKLET_SOURCE 一致性 oracle / barge 状态机驱动；删除会迫使改写/放宽 live 回归，按 E15「若测试仍依赖则停止并报告」暂留并登记，后续迁移测试后再删。`tests/index.js` 旧入口不完整，全量请用 `npm test` |
| E16 | P3 | ✅ 已修复 | `live2d-mixer-core.js`：seen 完成/过期/取消转有界 tombstone（30s/512，超限淘汰最旧 done，长跑不增长）；`cancel(undefined/null/{}/仅reason)` 统一取消全部、非法参数返回 ok:false；ParamMouthOpenY 文案明确 overrideMouth:true 也不适用（含别名）；测试 `live2d-mixer-shared.test.mjs` E16 三组；全量通过 | 无 |

### 5.2 验证命令与真实输出

- **插件全量（最终）**：在 `dsh-plugin/lysmor-companion` 执行 `npm test` → 脚本 `node scripts/run-tests.mjs` 显式列出 110 个 `tests/**/*.test.mjs`：
```text
[lysmor test] explicit files: 110 (tests/**/*.test.mjs)
1..1315
# tests 1317
# pass 1316
# fail 0
# cancelled 0
# skipped 1
# todo 0
# duration_ms 10193.043
exit 0
```
  既有 1 skipped 保留（未新增 skip）；曾一次全量出现 `tests/events-sse.test.mjs` 20ms 心跳计时 flaky（单独 8/8 pass 173.867ms，全量重跑 green），已在审计 §36.3 记录，与新改动无关。
- **聚焦回归（docs-fixer）**：`node --test --test-force-exit tests/presence.test.mjs tests/m4-frontend.test.mjs tests/exposure.test.mjs tests/exposure-single-source-lint.test.mjs tests/exposure-lifecycle-wiring.test.mjs tests/voice-env.test.mjs tests/session-state.test.mjs` → `tests 69 / pass 69 / fail 0 / skipped 0`，exit 0。
- **语法**：`node --check` 对编辑的 5 个 JS 文件 exit 0。
- **Python（docs-fixer 复核 E5）**：`py -3 -m unittest discover -s tests -p test_gate.py -v` → `Ran 30 tests in 0.010s / OK`；`py -3 -m unittest discover -s tests -p test_lifeviz_cors.py -v` → `Ran 10 tests in 0.587s / OK`。t3 全量：`tests` 591 OK、`tests_py` 35 OK。
- **构建（待主代理）**：docs-fixer 未运行 `node build.mjs`（保持只改授权范围）。当前 `lib/session-state.js` 已是显式 primary 语义、`lib/client.js` 已含注入前导（parity/cue 全量通过）；但 `src/index.js` 在 t9 的 onCallEnded 认领改动尚未由 build 刷入 `lib/index.js`，主代理最终 build 后须复跑 `npm test` 并核对 `lib/**` 与 `src/**` 同步。
- **子任务报告证据（t1–t6/t9/t10）**：t1 聚焦 41/41；t4 聚焦 237 tests 全过；t5 聚焦 16/16；t6 聚焦 102/102；t9 聚焦 32/32 + 临时 lib 副本 cue 8/8；t10 runtime-apply 16/16、cue 8/8；t3 新增 gate 17 + lifeviz 10 条。上述均被最终全量 1317 tests/0 fail 覆盖。

### 5.3 残余风险（收口前快照；逐项处理结果见 §5.5）

1. **真实 DSH 宿主未验收**：strict 默认下的工具可见/拒绝矩阵、`tools.restrict({allow})` 语义、`llm/stream` 正式钩子端到端过滤、systemPrompt section 真实发出时序仅单测/mock；异常时显式 `exposure.mode='legacy', scopeEnforcement='legacy'` 回退。
2. **E9 迁移**：显式 primary 语义下，已落盘但无 `__primary` 的旧 bound 会话不再 active，用户需重新 `/lysmor on` 认领或显式迁移；本轮不自动改写用户 session-state 文件。
3. **E10 生产数据根**：真实侧车无 `is_owner`，matched 依赖服务端同源 social snapshot 的 owner_id；路径不一致/快照缺失会 fail-closed 按旁人拒绝（不会误放行），需上线前确认 `bridge.fishRuntimeDir` 与侧车数据根一致；既有唤醒词/称呼仍允许旁人称呼放行（按原设计）；未做真人语音准确率/EER 校准。
4. **E15 未完全删除**：`audio/capture.js` 与 `barge.js` 因 live 测试仍作为 oracle/驱动暂留（详见审计 §36.2）；双实现漂移风险仍由现有测试守护，后续迁移测试后再删除。
5. **E11 存储**：delegations 记录仅内存，不跨宿主重启持久化。
6. **真实 Chrome/全矩阵**：E8/E16 只做 Node/注入一致性自动测试，本轮未重做真实 Chrome 逐帧/像素复验；T1–T20 多浏览器像素回归、P4–P7 真宿主/真实 sidecar 模型路由/workshop 真宿主仍未验收。前文真实 Chrome 证据为阶段性采样，不替代全页验收。
7. **最终 build 与旧测试入口**：`lib/index.js` 等生成物需主代理 `node build.mjs` 刷新并复跑全量；`tests/index.js` 旧入口未登记所有新测试，完整验证请用 `npm test`。
8. **已知计时 flaky**：`tests/events-sse.test.mjs` 20ms 心跳用例在并行高负载下偶发（单独 8/8、全量重跑 green），非本轮引入，建议后续改用假时钟/放宽阈值。

### 5.4 文档同步清单

- [IMPLEMENTATION-AUDIT.md](IMPLEMENTATION-AUDIT.md) §36（E1–E16 账本、E15 死码明细、验证输出、残余风险、变更文件）。
- [ADR 0003](adr/0003-exposure-and-live2d-implementation-status-2026-12-19.md)「后续修订（2026-12-19 全量审计整改 E1–E16 最终落地）」。
- [design-single-source-exposure-2026-12-19.md](design-single-source-exposure-2026-12-19.md) 附录 C + 顶部状态；[design-live2d-free-motion-2026-12-19.md](design-live2d-free-motion-2026-12-19.md) 附录 E + 顶部状态；[design-detached-call-control-2026-12-18.md](design-detached-call-control-2026-12-18.md) §11；[design-social-wiring-contract-2026-12-18.md](design-social-wiring-contract-2026-12-18.md) §8；[ui-design.md](ui-design.md) E5 接口安全/CORS；[live2d-free-motion-operations-2026-12-19.md](live2d-free-motion-operations-2026-12-19.md) 默认矩阵/验证入口；[DESIGN-INDEX.md](DESIGN-INDEX.md) 状态行/§8；根 [README.md](../README.md) OBS 死节/状态行；插件 [README.md](../dsh-plugin/lysmor-companion/README.md) 整改落地节。


### 5.5 残余风险逐项收口（2026-12-20）

> 以下每条对应 §5.3 的编号；验证均在当前工作树重跑，命令与输出为实跑结果。

| # | 收口结果 | 处理与证据 |
| --- | --- | --- |
| 1 | ✅ 真实宿主 API 已实测（剩余：真实 GUI 全页人工点验） | 从 `D:/DSH/resources/app.asar` 提取已构建的 `@deepseek-ai/*` lib，用真实 `cordis.Context` + 真实 `ToolsService` + `NativeToolRegistry` + `dsh-scope.createScope` 运行插件真实适配器：`mountExposureTools` 注册 **26**；strict 下 `applyAgentExposurePolicy`：unbound 可见 **0**、bound **21**、再 unbound **0**、control **26**；`releaseAgentExposurePolicy` 释放后恢复 **26**；真实 `restrict({allow})` 对未知名/保留 `run_code` 抛错、own-scope 工具不受 inherited restriction 限制。真实 Cordis `waterfall(ctx,'llm/stream', options, next)` 实测监听器收到 `(options,next)`、返回包装流可被消费（与插件 `ctx.on('llm/stream',{global:true,prepend:true})` 签名一致）。 |
| 2 | ✅ 已实现旧状态自动迁移 | `src/session-state.js` 新增 `hasExplicitPrimary` / `migrateLegacyPrimary`；`src/index.js` `loadStore` 仅当文件**完全没有 `__primary` 字段且存在 bound 候选**时按 sid 字典序补选并原子写回；显式空串 `__primary:''` 表示已明确无主，不迁移。测试：`tests/session-state.test.mjs` 迁移单测 + `tests/exposure-lifecycle-wiring.test.mjs`「E9 旧状态迁移」集成用例（验证落盘与 active）。 |
| 3 | ✅ 侧车显式给出主人归属 | `runtime/fish_runtime/lifekernel/social/call_voice_session.py` `_resolve_person_label` 的 matched 标签新增 `is_owner: bool(person.get('is_owner'))`；插件 `sidecarVoiceprintEvidence` 优先使用 `label.is_owner`（true 即主人，false 即旁人），不再要求插件与侧车 data_root 的 owner_id 路径一致；`tests/call-hub.test.mjs` 新增显式 owner/guest 断言，`tests/test_social_call_voice_session.py` 断言 matched owner=true / guest=false。 |
| 4 | ✅ 已完全删除 | 删除 `src/audio/capture.js`、`src/barge.js` 及 `lib/` 副本（`src/audio/`、`lib/audio/` 空目录移除）；新增 `tests/helpers/client-inline.mjs` 从真实 `src/client.js` 切片/VM 加载音频纯逻辑与 `createBargeLocal`，`m5-asr`、`m5-wiring`、`barge`、`barge-gate`、`speaker-bridge` 全部改为直接验证浏览器真实内联实现，不再存在第二份源文件。 |
| 5 | ✅ delegations 已持久化 | `src/call-tools.js` 将 `delegationsByOwner` 原子落盘到 `<STATE_DIR>/call-delegations.json`（可由 `delegations.file` 覆盖），启动加载、TTL/owner 上限/通话结束清理均同步落盘；`src/index.js` 传入 `stateDir: STATE_DIR`。`tests/call-tools.test.mjs` 新增「重启恢复 + 清理后不复活」用例。 |
| 6 | ✅ 真实 Chrome 渲染 + 像素变化已验证 | 用本机 Chrome headless（ANGLE SwiftShader）加载构建后的 `lib/client.js` 与真实 `assets/live2d/model/c_0120.model3.json`（PIXI + Cubism4）：mixer 假模型探针 `v1=4.524, v2=15.027`（500ms 内 ParamAngleX 由约 0.15 到 0.50 比例）；真实模型渲染 `baseNonEmpty=1018567` 像素，推入 `ParamAngleX 0→30` clip 后 `afterNonEmpty=1019541`、`changedPixels=168334`、`angle=15`，`glErr=0`、`mixer=true`。未声称覆盖所有浏览器/所有预设的 T1–T20 人工视觉矩阵。 |
| 7 | ✅ 已重建并全量复跑 | `node build.mjs` exit 0；`src/**/*.js` 与 `lib/**/*.js` 86:86 一一对应、除注入的 `client.js` 外逐字节一致；`lib/client.js` 含共享 sampling/mixer 注入且仅 1 份 `createClipMixer`。JS：`node scripts/run-tests.mjs` → **tests 1320 / pass 1319 / fail 0 / skipped 1**（既有 1 skip），exit 0。Python：`tests` **591 OK**、`tests_py` **35 OK**。 |
| 8 | ✅ 已消除固定睡眠假红 | `tests/events-sse.test.mjs` 心跳用例由固定 70ms 改为最多 2s 的有界轮询（收到 ≥2 次即通过），避免并行负载下时间片抖动假红。 |

**仍保留的非代码/产品边界（不属于可修 bug）**：真实侧车声纹模型的 EER/准确率未做真人校准；既有“唤醒词/称呼可让旁人放行”为原产品语义；lifeviz 仍监听 0.0.0.0 但跨源浏览器读取已由 Origin/Sec-Fetch-Site/Host 拒绝且 LAN 需口令；真实运行中的 Electron GUI 全页人工点验未代替自动与真实宿主探针。
