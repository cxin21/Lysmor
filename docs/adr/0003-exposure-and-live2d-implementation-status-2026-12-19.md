> **文档状态：canonical（ADR，当前有效决策记录）** · 导航见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)

# ADR 0003 · Exposure M0–M3 与 Live2D 自由动作 P0–P3 实施决策及未决项（2026-12-19）

- 日期：2026-12-19
- 状态：已采纳（本轮实施记录；未决项明确标出，不冒充已完成）
- 相关：[IMPLEMENTATION-AUDIT.md](../IMPLEMENTATION-AUDIT.md)、[唯一源暴露设计](../design-single-source-exposure-2026-12-19.md)、[自由动作设计](../design-live2d-free-motion-2026-12-19.md)、[相机设计](../design-live2d-camera-2026-12-19.md)、[ADR 0002](0002-design-doc-status-and-canonical-map.md)

## 背景

本轮按两份 canonical 设计做可回退增量实现。源码与设计在多处不一致/不完整：设计是目标，不是实现证据；以下决策以 live source + 实跑证据为准，并记录冲突与取舍。

## 决策

1. **作用域矩阵冲突（exposure §5.5 vs §7.3）**：§5.5 规定 talk 无工具，§7.3 建议 4 个只读 call 工具作用域含 talk。以 §5.5 + `TALK_CONTRACT`“不调用工具”为准：strict 下 `talk`/`branch`/`unbound` 的 `allowedToolNames` 为空；4 个只读 call 工具（workspaces_list/sessions_list/models_list/delegations_list）实际 scopes 为 `bound, rational, control`；5 个管理工具仅 `control`（`src/exposure/tools/call.js`）。设计 §7.3 应在下次编辑时加注解。
2. **strict 默认与 legacy 回退**：本轮按收紧目标设 `config.exposure = { mode:'registry', scopeEnforcement:'strict', audit:{enabled:true} }`。设计 §5.9 原计划迁移初期 legacy 默认、M3 真宿主验收后 strict；因真宿主尚未验证（审计 C3），保留 `scopeEnforcement:'legacy'` 回退开关，且适配器在无法枚举宿主可见工具时退回 guard-only，不盲目 `restrict({allow})`。**风险**：若真实 DSH `restrict({allow})` 语义与假设不符，可能影响工具可见性；上线前必须在真实宿主核对矩阵。
3. **工具适配器测试兼容路径**：`mountExposureTools` 的 `execute` 在 `exec == null`（测试/内部直接调用未传 exec）时按 control scope 放行；真实宿主调用总是传 `exec`，此时按 `resolveScope(exec.agent)` 严格执行并用 guard 二次拒绝。该兼容只为既有单测，不应被任何生产路径依赖；M4 应迁移测试后移除。
4. **animate schema 门控与握手**：`lysmor_live2d` 的 `op` 枚举、描述按 `live2d.freeMotion.enabled` 启动期过滤（`compileToolSchema` + `opGates`）；默认关闭时 schema 不含 animate、调用返回 `FEATURE_DISABLED`；`dryRun:true` 是只读校验，关闭时也允许用于开发预览；`op=rig` 只读查询默认常开。实际 animate 要求客户端在 `/live2d/meta` 上报 `protocolVersion>=2` 且 supports 含 `clipMixer`，否则 `E_CLIENT_UNSUPPORTED`。入队条目 `ttlMs=15000`；同一会话同一 turn 最多 2 次 animate 尝试（含校验失败重试），`reset` 清除当前 turn 计数。入队≠渲染完成，完成以客户端 `/live2d/ack` 为观测。
5. **Rig 所有权**：`ParamMouthOpenY` 永远 `UNOWNED_OR_LOCKED`（TTS 电平所有）；`PartOpacity*` 永远拒；`ParamEyeLOpen/ROpen` 默认 owner=runtime，程序需顶层 `overrideBlink:true` 才允许控制；`ParamEyeBallX/Y` 与 `ParamAngleX/Y/Z` 默认 clip。该规则比设计 §8.1 现有样例更严格，文档示例需补 `overrideBlink:true`；以 `tests/live2d-motion.test.mjs` 与 live module 为准。
6. **提示词/审计冲突未决**：`recordInjection` 仍保留 `preview` 前 600 字（`src/index.js:619-624`），与 exposure §5.7“审计只记录 metadata、不含正文”冲突；本轮不擅自删除（会改变面板诊断与测试）。**建议（需负责人拍板）**：默认仅 metadata，预览改为显式本地诊断开关/脱敏后开启；不要把它当规范已满足。
7. **控制会话“每轮调用工具”只是提示要求**：`CALL_CONTROL_PROMPT` 仍写“每一轮口语回复都要至少调用一次 lysmor_live2d”，但运行时无硬保证；模型不调时只有 `autoLive2dForControl` 按文本情绪推断兜底，source=`auto` 与设计枚举（llm/director/inline/runtime）不一致。该差异记入审计 E3；P4 前不得宣称“每轮必调用/必执行”。

## 实现分级（不夸大）

- **Exposure**：M0（golden 快照/校验器/单测）与 M1（26 工具元数据 registry + 唯一适配器注册/execute 二次门禁 + 静态扫描）✅ 本轮完成；M2 仅静态稳定规则 + TTS prompts + section 适配器 + 审计字段子集 ✅，动态/aux/context 模板迁移未完成（C1）；M3 策略矩阵/guard/per-agent restrict 代码与单测 ✅，真实 DSH 宿主验收 ⏳（C3）；M4 清理部分完成（旧 no-op/兼容导出/legacy 分支仍在，A1–A4/C2/E7）。
- **Live2D 自由动作**：P0 纯模块/测试基线 ✅；P1 仅 800ms 轮询链路 + 客户端基础 clip mixer（无 SSE/无抢占淡出完整/TTL/隐藏暂停，真机未验）🔶；P2 rig 真实画像 ✅；P3 服务端校验/编译/dryRun/能力门控/入队/ack/2 次上限/reset ✅，客户端基础播放代码 ✅，真 Chrome 逐帧/像素验收 ⏳（C10）；P4–P7 未实现，flags 默认关闭（C6–C9）。
- **相机/站位**：维持既有 79c7201 基线（D11），本轮只读核对 + 旧测试通过，未重新做真 Chrome 验收。

## 后果

- 未完成项与风险集中登记在 [IMPLEMENTATION-AUDIT.md](../IMPLEMENTATION-AUDIT.md)；任何“全部实现/全阶段验收”的声明在本 ADR 更新前均不成立。
- 回滚：`config.live2d.freeMotion.enabled=false`（默认）即可禁用 animate 下发；`config.exposure.scopeEnforcement='legacy'` 可恢复迁移前工具可见性策略（真实用户配置由用户修改，本仓库不改运行配置）。实现回滚需按 `git diff` 逐文件评审，不执行破坏性 git 操作。
- 后续新增/修改设计状态须同步 DESIGN-INDEX；设计正文中的历史“未实现/仅设计”原句保留不改，由本文与索引说明当前推进阶段。

## 后续修订（2026-12-19，设计对照对齐）

> 以下为后续轮次修订，不改写上文历史决策/快照，只更新当前有效口径与实现状态。

- **默认值对齐设计**：`config.exposure` 现默认 `{ mode:'legacy', scopeEnforcement:'legacy', audit:{ enabled:true } }`，`normalizeExposureConfig({})` 缺省也返回 `legacy/legacy`；只有显式配置 `registry`/`strict` 才启用收紧策略。真实 DSH 宿主 M3 验收通过后再按设计切默认（决策 2 的 strict 默认回退，见 IMPLEMENTATION-AUDIT §20）。
- **Live2D 灰度默认**：`live2d.clipMixer.enabled` 默认回退 `false`（P7 保守矩阵，P1 完整验收后再开启）；freeMotion/director/lifeLayer/contract/inlineMarkers/workshop 仍默认 false，`rational.l0:true`。
- **决策 6 已收口**：`recordInjection` 当前只写元数据 `{at,kind,session,chars,hash,manifestVersion,manifestHash,entryIds[,turn,scope]}`，不再保存 `preview/text`；E2 历史行仅作历史快照。
- **实现分级更新**：Exposure M0/M1/M2 完成并有测试（ContextEntry 27 条；动态/aux/context 已迁）；M3 代码+单测完成、真实宿主未证故默认 legacy；M4 主体清理完成、保留 adapter legacy 回退分支。Live2D P1 共享采样/SSE 退避与重连/amp-duration 局部真实 Chrome 已验证；P4–P7 代码模块/测试与部分真实 Chrome 证据已落地；真实 DSH 宿主、T1–T20 全矩阵与部分真机视觉仍未验收，详见 [IMPLEMENTATION-AUDIT.md](../IMPLEMENTATION-AUDIT.md) §7–§20。

- **决策 7 已修订（2026-12-19 第二十二轮）**：`CALL_CONTROL_PROMPT` 当前已明确“控制会话不再强制每轮调用本工具”；`autoLive2dForControl` 仅在 `live2dDirectorOwning(sid)`（enabled && !shadow && 存在非 idle 导演状态）时让位，shadow 或无导演状态时保留旧 auto 表情兜底；`source=auto` 已计入 `actionsBySource.auto` 与 `/live2d/status` observability。
- **M2 全表面审计接入**：`index.js` 已调用 `setAuditSink(auditSink)`；aux/TTS/context 的 `recordExposure` 元数据进入主 `cache.injections`（kind 区分、cap 40），主注入 channel `injected:*` 不重复；`context.js` 使用 `EXPOSURE_MANIFEST_VERSION` 单源。
- **真实客户端身份与策略默认**：客户端加载模型后记录并上报实际 `modelId`；服务端 `/live2d/meta` 在 `modelHash` 缺失且 modelId 匹配时用 `exposureRigCatalog().modelHash` 补全；真实 dsh web 复验得到 `sha256:` 前缀 hash。`policy.js` helper 缺省 enforcement 统一为 legacy 对齐配置；`call-hub.handleSay` 强制 callToken 校验。
- **设计澄清**：L0 采用运行期 ranges + claimed 过滤标准参数（非全量 Rig Catalog ownership）；眼睛控制需 `overrideBlink:true`（决策 5 为准）；P6 pickup/gait/walk 在真实 rig 中 unsupported/experimental；新 Live2D 能力默认关闭的保守矩阵不变。

## 后续修订（2026-12-19 全量审计整改 E1–E16 最终落地）

> 本节推翻/更新上文若干历史快照：默认值、策略生命周期、inlineMarkers、审计与通话状态以本节与 live source 为准；历史决策保留不改写。完整证据与残余风险见 [IMPLEMENTATION-AUDIT.md](../IMPLEMENTATION-AUDIT.md) §36、[audit-remediation-plan-2026-12-19.md](../audit-remediation-plan-2026-12-19.md) §5。

1. **作用域与默认（更新决策 2 与“默认值对齐设计”）**：`config.exposure` 默认恢复 `{ mode:'registry', scopeEnforcement:'strict', audit:{ enabled:true } }`，`normalizeExposureConfig({})` 缺省也是 registry/strict；仅显式 `legacy` 才回退全部 26 工具。strict 矩阵：unbound/talk/branch=0，bound/rational=21，control=26；4 个只读 call 工具 scopes 为 bound/rational/control，5 个管理工具仅 control。**真实 DSH 宿主 `restrict({allow})` / `llm/stream` 端到端仍未验收**，作为残余风险保留；legacy 显式回退可用。
2. **E2 策略生命周期（更新 M3）**：per-agent restriction 由 `src/exposure/adapters/dsh-tools.js` 的 WeakMap 持有并可释放；状态变化重算先 release 旧 restriction 再按当前 scope 重新计算 allow（跳过宿主禁止点名的 `run_code`）；branch 期间仍登记 agent；无法枚举/无 restrict 时退回 guard-only。`index.js` 在 `/lysmor`、`/rational`、绑定/解绑/primary/control、talk/通话起止、pre-step、工具执行后同步；`resolveScope` 只把 active bound 视为 bound。
3. **E3 inlineMarkers（更新决策 4 / 审计 C7）**：改为宿主正式 `llm/stream` waterfall 出站变换（新增 `src/live2d-inline-outbound.js`：每 text block index 独立 parser、交错 delta、block-end/finish/abort flush、权威 block-end 文本由已过滤文本重建；`agent/assistant-stream` 不再被当作改写通道）。`live2dFeatureFlags().inlineMarkers` 仅在配置请求且钩子安装成功时为 true，否则恒 false 并回显 `inlineMarkersRequested`。默认 `enabled=false`。真实宿主端到端过滤未验。
4. **E6/E12/E13 单一来源与审计（更新 M2/决策 6）**：11 个 `src/exposure/renderers/*` 收编全部模型可见包装/风格/voice 规则（manifest 实测 26 tools / 63 rules / 27 contexts）；业务模块只读数据/解析并 re-export 旧 API，静态 lint 防回流。`sectionMode` 记 `{ bound, emitted, hash, version }`，`includeL1` 以 emitted+manifest version 为准，非 primary 空前缀后转 primary 补 L1；entryIds 全链路汇总（assembler+motion、persona、降级/标题/生命/快照/回忆），persona 记 `ctx.persona.card` 且 section row `source=persona`；审计只记白名单元数据、不存正文/preview（决策 6 已收口，历史记录不改）。`compileAgentContext` 死导出已删除（src+lib）。
5. **E4 voice env**：`resolveVoice(cfg, env = process.env)`；`synthesize`/`streamSynthesize`/`transcribe`/`voiceStatus` 默认读 process.env；仅 env Key 时 `keySource='env'` 且不再误报缺 Key。
6. **E5 lifeviz/gate CORS**：`gate.check` 对回环与远程请求校验 Host/Origin/Sec-Fetch-Site（拒绝跨源、Origin:null、跨站、DNS rebinding Host、带凭据/路径/查询的非法 Host/Origin）；`lifeviz /api/state` 移除 `ACAO:*`，恒发 `Vary: Origin`，仅回显回环主机 Origin；无浏览器来源头的本机原生调用保持兼容。监听地址仍 `0.0.0.0`、LAN 仍需口令（残余）。
7. **E7/E8/E14/E16 Live2D**：E8 抽出纯共享 clip mixer `src/live2d-mixer-core.js`（Node `live2d-motion.js` re-export；`build.mjs` 注入 `lib/client.js`，浏览器只保留应用层；loop/steal 120ms/fade/restore/TTL/事件幂等）。E16 seen 完成/过期/取消转有界 tombstone（30s/512），`cancel()`/`null`/`{}` 统一取消全部，`ParamMouthOpenY` 文案明确 overrideMouth:true 也不适用。E7 非 dryRun animate 提交在校验入口计数（失败也消耗），同实例同 turn 最多 2 次，dryRun 只读不计，按 sid/turn 清理并在轮末/生命周期清理。E14 `/live2d/status` 的 `director.stateCount` 用 `Object.keys(getAllStates()).length`。flags 默认保持保守（clipMixer/freeMotion/director/lifeLayer/contract/inlineMarkers/workshop=false，rational.l0=true）。
8. **E9 会话单主（更新控制会话状态）**：`src/session-state.js` 为唯一纯模块；读取只认显式 `__primary`（绝不自动选举），空串/缺失=无主；`control:true` 始终 active 且不参与 primary 选举；绑定无主时成为 primary，已有 primary 不抢占（takeover 才接管）；解绑 primary 按 sid 字典序选举下一个 bound 或写 `''`（不 delete，防 saveStore 合并复活）；`/lysmor off` 清 primary；`onCallEnded` 退出 control 后若无显式 primary 则认领该会话；index `/lysmor`、`/rational`、call-tools sessionCreate/Update/List 共用 sessionView。未认领 primary 时 `/voice/say` 等仍按 `E_NO_BIND` 拒绝（保留 cue 契约）。
9. **E10 通话声纹（更新通话声纹门）**：控制分支忽略客户端 `owner/ownerScore/profileMatched/diarized/wakeWord`，仅用 `voiceToken` 让服务端调侧车 `/call/utterance`（2500ms）；`sidecarVoiceprintEvidence` 映射：显式 owner 或 `matched/confirmed` 且 `person_id === 服务端 social owner_id` 才放行；matched 非 owner/provisional/acquaintance→other-speaker；unknown/ambiguous/uncalibrated/opted_out/disabled→voiceprint-unknown；`E_UNKNOWN_TOKEN` 视为未确认；无 token/侧车不可用走既有 `voiceprint-unavailable-open` 降级，`failCloseOnUnavailable=true` 仍拒绝。客户端只传 voiceToken+片段上下文。`handleSay` 给 prompt 传 AbortSignal（15s 超时），挂断 abort 在途 prompt 并三次 active 校验返回 `E_CALL_ENDED`；`originBriefSent` 仅在 prompt 成功且通话仍有效后置 true，失败可重发（`E_PROMPT_FAILED` 502）。**残余**：真实侧车响应无显式 is_owner，真实 matched 依赖与侧车同源的 social snapshot owner_id；路径不一致/快照缺失会 fail-closed 按旁人拒绝，上线前核对 `bridge.fishRuntimeDir` 与侧车数据根；既有唤醒词/称呼语义仍允许旁人称呼放行（按原设计）。
10. **E11 delegations**：默认 `concurrency=8`(1..32)、`probeTimeoutMs=2500`、`totalTimeoutMs=4000`（整轮共享 deadline，含 list/listDescendants/state 探测）、TTL=6h、maxOwners=32；`onCallEnded` 经 `registerCleanup` 清理当前控制会话记录；仅内存不跨重启持久化（残余）。
11. **E15 死码清理与测试入口**：删除 `compileAgentContext`；删除死模块 `src/presence/expression.js`、`src/presence/lipsync.js`、`src/speech/voiceprint.js`（及 lib 副本）与仅测死码的测试；`audio/capture.js` 与 `barge.js` 因 live 测试仍作为客户端内联实现的一致性 oracle/驱动而暂留并在审计 §36 登记。根 README 移除已删除的 `code/app/obs_overlay.py` OBS 节；`package.json` 新增 `test`: `node scripts/run-tests.mjs`（显式递归列出 `tests/**/*.test.mjs` 传给 `node --test --test-force-exit`）。
12. **验证与残余**：Node/Python 自动测试与残余风险见 [IMPLEMENTATION-AUDIT.md](../IMPLEMENTATION-AUDIT.md) §36 与 [audit-remediation-plan-2026-12-19.md](../audit-remediation-plan-2026-12-19.md) §5；最终 `node build.mjs` 与全量复跑由主代理执行。本轮不宣称真实 DSH 宿主、真实 Chrome 全页/T1–T20、真实侧车模型/路由已验收。

## 残余风险收口（2026-12-20）

- **真实 DSH 宿主语义**：已从安装包提取真实构建的 `ToolsService` / `NativeToolRegistry` / `dsh-scope.createScope` 运行插件真实适配器：26 工具注册，strict 下 unbound 0 / bound 21 / unbound 0 / control 26，释放后恢复 26；真实 Cordis `llm/stream` waterfall 签名实测一致（监听器 `(options,next)`，返回包装流可消费）。
- **E9 迁移**：`migrateLegacyPrimary` 仅在状态文件缺失 `__primary` 且有 bound 候选时按 sid 字典序补选并原子落盘；显式 `__primary:''` 保持无主；新增纯模块与真实 load 集成测试。
- **E10 数据根**：侧车 matched 标签新增 `is_owner` 显式归属，插件优先使用它；不再依赖插件与侧车 social snapshot 路径一致；Python 与 JS 测试覆盖 owner/guest。
- **E15**：`src/audio/capture.js`、`src/barge.js` 及 lib 副本已删除；测试改由 `tests/helpers/client-inline.mjs` 从真实 `src/client.js` 切片验证。
- **E11**：delegations 原子落盘 `<STATE_DIR>/call-delegations.json`，重启恢复，清理/TTL 同步落盘。
- **真实 Chrome**：Chrome headless + SwiftShader 加载构建后的 `lib/client.js` 与真实 Live2D 模型；mixer clip 使 `ParamAngleX` 达 15，渲染像素 `changedPixels=168334`、`glErr=0`。
- **最终验证**：JS `tests 1320 / pass 1319 / fail 0 / skipped 1`；Python `tests 591 OK`、`tests_py 35 OK`；`node build.mjs` 后 src/lib 86:86 同步。仍保留：真人声纹准确率未校准、既有唤醒词语义、真实 Electron GUI 全页人工点验。详见 [audit-remediation-plan-2026-12-19.md](../../audit-remediation-plan-2026-12-19.md) §5.5。
