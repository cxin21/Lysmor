# M7 Stage 1（Barge 说话人门）独立审查报告（2026-12-18）
> **文档状态：review（审查/验收记录，非规范）** · 主题归口与最终状态见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)

> 审查对象：仓库 `D:/DSH-PLUGIN/Lysmor` 当前未提交工作树（基线 commit `8449ebc`）。修改文件：`dsh-plugin/lysmor-companion/src/client.js`、`src/config.js`、`tests/config.test.mjs`、`tests/index.js`；新增 `tests/barge-gate.test.mjs`。
> 审查角色：独立审查者 `m7-rev-barge`（非作者）。只读源码/测试；独立探针、备份与负控产物在 `dsh-plugin/lysmor-companion/.out/rev-m7-1/`（未改仓库已跟踪文件）；仅新增本报告，未提交 git。
> 设计基线：`docs/research/2026-12-18-m7-improvements-design.md` Stage 1（§Stage 1，第 5–40 行）。

## 1. 结论

**结论：needs_revision**。

- 核心门控数据流（duck/缓冲/300ms 单次探测/16k 降采样/超时与异常 unknown/每段一次/wakeWord 覆盖/pendingEvents 顺序/pending→other/pending→silent/suppress 仅影响 barge 不影响 ASR/静音复位/非播放态清理/close 清理定时器）实现正确，独立探针 **46/46** 通过；定向测试 **199/199** 通过；全量 **919 tests / 918 pass / 1 skip / 0 fail**（~50.67s）；3 组负控真红、恢复后 sha256 一致且重跑绿。
- **但存在 2 个 High 问题（需修后才能 pass）**，均由新增的“引擎创建时异步 GET `/config`”生产路径引入：
  1. **H1**：`/config` 在 base barge 已调用过 `onBargeSuspend`（≥500ms）之后才返回/失败，随后 provider 判 `other` 时，`cancelOther` 因 `wasSuspended=true` 跳过 `onBargeResume`；`barge.reset()` + `suppressOther` 后 TTS 仍处于 `SPEECH.duck/suspend` 的静音冻结态，且静音帧只清 gate 状态不再恢复音量，播放会一直卡住直到下一次 owner commit/stop。独立探针 i1/i4 已复现（事件 `[duck, suspend]`、`resume=0`、静音后 `ducking` 仍为 true）。
  2. **H2**：`/config` 请求失败（reject/非 JSON/无超时挂起）或 provider 在引擎创建后才注入时，`bargeGateEnabled` 保持默认 `true`、阈值保持默认 0.45；即使用户配置 `addressee.bargeGate.enabled=false`，仍会调用 provider 并执行门控，违反“关闭 → 不调用 provider、与旧路径完全一致”的契约。独立探针 i4 已复现（fetch reject 后 `probe` 仍被调用 1 次并门控）。
- 另有 3 个 Medium：生产路径每次 `startVad` 拉整份 `/config`（服务端 `await listHostModels()`，无超时/缓存，pending 期间门控等于关闭，且设计基线未定义此路径）；`other` 判定后 `onBargeResume` 立即触发（~320ms，早于设计 §客户端数据流 4 的 suspend/commit 到达时取消，测试 a 未钉住时序）；`barge-gate.test.mjs` 未覆盖生产 `/config` 路径及上述竞态。
- 配置层（`DEFAULTS.addressee.bargeGate.enabled=true`、`BOOL_PATHS`、缺省/脏值/引用隔离）与测试适配合理，未削弱原有关键断言；仅保留 low 级 `ADDRESSEE_DEFAULTS` 双源漂移提示。
- `/config` GET 已核对：响应经 `redactSecrets` 脱敏（敏感键 `***`），`guardRoute` 同源/回环/token 守卫，响应结构 `{ok:true, config:{addressee:{...}}}` 与客户端读取路径 `res.config.addressee.bargeGate.enabled` 一致；**未发现密钥泄漏**；问题在重量、延迟/失败语义与设计偏差，而非脱敏漏洞。

## 2. 设计对照（逐条）

### 2.1 目标与非目标

| 设计项 | 实现/测试核对 | 结论 |
|---|---|---|
| 播放态（`SPEECH.isAudible()`）下，provider 判 `ownerScore <= rejectThreshold` 且 `wakeWord !== true` 不 suspend/commit | `client.js:835-845` 判定；`:846-860` 取消；`:1050-1070` 播放态分支；独立探针 a/g、测试 a/g 通过 | 符合（但见 H1/M2） |
| 阿澈或无法判定保持旧 barge 行为 | owner 0.90（探针 b）、无 provider/throw/reject/非法/超时（探针 c、测试 c）、wakeWord true（探针 d、测试 d）均 suspend+commit | 符合 |
| 不改 `src/barge.js` 阈值常量 | `git status`/`git diff --name-only` 未含 `src/barge.js`；sha256 `230017302046FE58...` 前后一致；`client.js` 的 `createBargeLocal`（:3620-3648）不在 diff 内 | 符合 |
| 不改非播放期 VAD/ASR | 非播放态仍走原 VAD/ASR；门控代码仅在 `if (o.barge) if (playback)` 内；独立探针 g 非播放态 0 探测 0 barge 事件；suppress 期间 ASR final 仍触发（探针 `suppressOther` 项） | 符合 |
| 不新增模型权重/不做每帧推理 | 仅按段一次 `provider.probe(samples16k)`（`client.js:883-913`），无模型文件改动 | 符合 |

### 2.2 配置（config.js）

| 设计项 | 实现/测试核对 | 结论 |
|---|---|---|
| `addressee.bargeGate.enabled` 默认 true | `config.js:53` DEFAULTS；`:194` `ADDRESSEE_DEFAULT_BARGE_GATE={enabled:true}`；`:224` defaultAddressee 拷贝；`config.test.mjs:284-293` 断言 `{enabled:true}`；探针/测试 e 缺省与显式均验证 | 符合 |
| `BOOL_PATHS` 归一 | `config.js:190` 加入 `'addressee.bargeGate.enabled'`；`config.test.mjs:324-357` 覆盖 `'false','0',0,'', 'true','yes',1,true,false` 及 fix 记录；实测通过 | 符合 |
| 缺省补齐（`{}`/无 bargeGate/无 enabled） | `config.js:301-310`；`config.test.mjs:324-337` 断言补默认且 fixes 为空；实测通过 | 符合 |
| 脏值回落默认并留 fix | `config.js:303-306` 对非对象（含 null/42/true/数组）回落 `{enabled:true}` 并 push `addressee.bargeGate` fix；`config.test.mjs:339-348` 覆盖 `'garbage', null, 42, true, []`；实测通过 | 符合 |
| 合法 false 保留、无 fix | `config.js:307-310` 不动布尔；`config.test.mjs:333-336`；测试 e / 探针 e/i3 均验证不调用 provider、旧 suspend/commit | 符合 |
| 引用隔离 | `config.js:224` `Object.assign({}, ADDRESSEE_DEFAULT_BARGE_GATE)`；`normalizeConfig` 先 `JSON.parse(JSON.stringify(...))`（`:315`）；`config.test.mjs:353-356` 修改归一结果不影响 DEFAULTS；实测通过 | 符合（可补 partial `{addressee:{}}` 路径） |
| 与 `ADDRESSEE_DEFAULTS` 差异是否合理 | `turn/addressee.js:7-20` 无 `bargeGate`（本阶段范围外未改）；`config.test.mjs:289-292` 仅剥离 `bargeGate` 后 deepEqual 其余全部字段，并单独断言 `DEFAULTS.addressee.bargeGate` 与 `{enabled:true}`。**未削弱其它字段断言**，适配合理；但双默认源无自动一致性保障（见 L1） | 合理，留 low 风险 |
| 复用 `speaker.rejectThreshold`/`probeTimeoutMs`，不加新数值配置 | 客户端 `applyGateAddresseeConfig`（`client.js:730-741`）读取 `addressee.speaker.rejectThreshold`/`probeTimeoutMs`，clamp 10..1000；探针 i5 验证 0.8 阈值与 120ms 超时生效；无新增数值配置项 | 符合（`/config` 读取路径见 H2/M1） |

### 2.3 客户端数据流（createWorkletVadEngine，client.js:705-940、1044-1096、1116-1126）

| 设计条目 | 实现位置与行为 | 核对结果 |
|---|---|---|
| 1. 首个有声帧立即 duck，不中断 | `onMessage:1053-1064` 先驱动 `o.barge.frame`，`handleBargeEvent:917-919` 立即 `onBargeDuck`；测试 a/b/f、探针 a/b/f：`duck` 均在 t=3000 触发 1 次 | ✅ |
| 2. voiced PCM 累积进本段 buffer，上限约 4s，静音/退出播放清空 | `appendGateSamples:787-805` 拷贝 Float32Array、非有限值置 0、`gateMaxSamples=round(rate*4)` 裁剪最旧样本；`resetGateSegment:821-831` 清空；静音帧 `onMessage:1064` 调 reset；退出播放 `:1066-1069` reset | ✅（探针未直接检查 4s 上限数值，但源码裁剪逻辑正确；4s 内实测 320ms 缓冲→5120 样本） |
| 3. 累积 voiced ≥300ms 且本段未探测且 provider 可用 → 降采样 16k 调 probe；150ms 超时；异常/超时/非法→unknown；每段只探一次 | `maybeStartGateProbe:883-913`：`gateDurationMs()>=300`、`probed` 置 true、`gate='pending'`、`downsampleTo16k(merged, gateSampleRate)`、`provider.probe(samples16k)`、`Promise.race` + 150ms 默认超时、`classifyGateResult:835-845` 处理 wakeWord/ownerScore/score/范围；测试 a/c、探针 a/c：每段 1 次、5120 样本、150ms 定时器 | ✅（`classify` 接受 `score` 兜底、downsample 异常回退见 L2/L3） |
| 4. 事件门控：duck 立即；resume 照旧 onBargeResume+barge.reset+清 gate；suspend/commit pending 暂存；owner/unknown 立即；other 不 suspend/commit，按 duck 状态 onBargeResume+barge.reset+suppressOther；pending 解析 other 丢弃 pending 并取消；pending 解析 owner/unknown 按序应用；pending 静音 resume 清 pending | `handleBargeEvent:914-940`；`resolveGate:861-882`；`cancelOther:846-860`；测试 a/b/c/g；探针 `pending-other`（suspend 暂存→resolve other→resume 1 次、无 suspend/commit、定时器清 0）、`pending-silent`（resume 1、无 suspend/commit、late probe 忽略）、`pending-owner`（suspend 一次、后续 commit 一次）全部通过 | ⚠️ 核心正确，但 H1（已 suspended 后 other 不 resume）与 M2（other 立即 resume 早于设计时机） |
| 5. wakeWord===true 覆盖 other 视为 owner | `classifyGateResult:839` 先判 wakeWord；测试 d/探针 d：0.10+true → suspend/commit，resume 0 | ✅ |
| 6. provider 缺失/超时/抛错/非法 → unknown 旧行为；绝不阻止阿澈打断 | 测试 c/探针 c 全部 5 类（无 provider、同步抛错、reject、非法字符串、越界 1.5）+ 永不 resolve 超时：均 suspend/commit、resume 0、probe 每段 1 次 | ✅ |
| 7. enabled=false 不 probe、旧路径 | 显式 config（测试 e/探针 e）与 fetch 返回 false（探针 i3）均 probe 0、suspend/commit 正常；**但 fetch 失败/晚注入不遵守（H2）** | ⚠️ 部分（H2） |
| 8. 非播放态清理 gate 状态 + 原 barge.reset | `onMessage:1066-1069` `resetGateSegment()` + `o.barge.reset()`；探针 g 20 帧非播放 0 探测 0 事件 | ✅ |
| 9. suspend/commit pendingEvents 顺序 | `handleBargeEvent:928-930` 去重入队；`resolveGate:869-881` 依次 suspend→commit，commit 前若未 suspend 先补 suspend，commit 后 resetGateSegment；测试 c5 与探针 `pending-owner` 通过 | ✅ |
| 10. other 取消后 suppressOther 到静音帧清除，期间忽略 barge 且不再探测 | `cancelOther:849-859`；`onMessage:1054-1056` suppress 分支跳过 `o.barge.frame`/append/probe，`!bargeVoiced` 时 `resetGateSegment()`；测试 a/g 与探针 a/g 通过；suppress 期间 VAD/ASR 仍运行（探针 `suppressOther` 断言 postAsr isFinal 带 audio 调用） | ✅ |
| 11. 定时器/close 清理 | `clearGateTimer:815-820`；`resetGateSegment:823`；`maybeStartGateProbe:905-909` 解析后清 timer；`close:1116-1125` 先 `closed=true` 再 `resetGateSegment()`；探针 h：解析后 activeTimers=0、close 后 0、fireTimers 无新增回调；测试 h 通过 | ✅ |
| 12. `createBargeLocal`/`src/barge.js`/其它模块不变 | diff 仅 4 个已跟踪文件；`src/barge.js` 未改；`createBargeLocal` 代码区无 diff | ✅ |

### 2.4 生产配置读取（实现新增路径，client.js:770-784）——重点核对

设计 Stage 1 原文**没有要求** `createWorkletVadEngine` 拉取 `/config`；实现新增“未显式注入配置且存在 `window.__lysmorSpeaker.probe` 时，异步 `fetchJson(API.config)` 读 `res.config.addressee`”。逐项核对：

1. **`/config` GET 是否脱敏**：是。`index.js:3496-3507` GET 返回 `{ok:true, config: redactSecrets(cfg), meta, fishSync, hostModels, configPath}`；`redactSecrets`（`index.js:3252-3262`）对敏感键（token/secret/password/key 等）递归遮蔽为 `'***'`。未发现明文密钥泄漏。
2. **是否需要会话/守卫**：`guardRoute`（`index.js:3321-3343`）先过 `routeGuard.guard`（`src/host/middleware.js:1-30`）：同源校验；GET 回环允许，非回环需有效 token；无 session 绑定（与设置页读取 `/config` 相同）。页面同源 fetch 可用；未新增越权面。
3. **是否可能慢或失败**：是，且无超时。`/config` handler 在 `sendJson` 前 `await listHostModels()`（`index.js:3506`），而 `listHostModels`（`index.js:3470-3480`）对每个 host provider `await llm.listModels(prov.id)`，另调 `describeFishLlm`；`fetchJson`（`client.js:89-91`）直接 `fetch` 无 AbortController/超时。慢/挂起时 `gateConfigPending` 长期 true。
4. **gateConfigPending 期间是否保持旧打断**：是。`maybeStartGateProbe:885` 直接 return，不探测；但 `onMessage:1057-1064` 仍驱动 base barge 并直接调用 `onBargeSuspend/onBargeCommit`（gate 为 null）。因此 pending 窗口内旁人说仍会打断（门控在首段/整通失效），且若 `/config` 在 suspend 后才返回会触发 H1。
5. **是否每次 startVad 多次请求/缓存**：每次 `createWorkletVadEngine` 一次 GET；不是每帧请求（探针 i6：10 帧后仍 1 次）。但 `startVad` 每次新建引擎都重新请求，无跨通话缓存（探针 i6：第二次引擎→2 次）；且即使全程非播放，引擎创建时也会请求（探针 i7）。
6. **字段名/结构匹配**：`res.config.addressee.bargeGate.enabled`、`addressee.speaker.rejectThreshold`、`probeTimeoutMs` 与服务端 `normalizeConfig`/`DEFAULTS` 结构一致；探针 i3/i5 用真实响应形状验证生效。✅
7. **是否应改用 `/voice/status` 或 startVad 已有配置**：**是，建议必须改**。`startVad` 在 `client.js:4353-4362` 已先 `fetchJson(API.voiceStatus)` 并从中取 `addressee.speaker.probeTimeoutMs`，但 `index.js:4323-4328` 的 `/voice/status` 目前只返回 `{addressee:{speaker:{probeTimeoutMs}}}`；将其扩展为同时下发 `bargeGate.enabled` 与 `speaker.rejectThreshold`（及已有 `probeTimeoutMs`），在 `createWorkletVadEngine` 选项中以 `config/addressee` 同步注入即可：零额外请求、无 pending/失败窗口、无整份 config/hostModels 暴露、与设计“仅 enabled 一项数值配置”一致。

### 2.5 验收测试与负控对照（设计第 30–40 行）

| 设计验收 | 仓库测试 | 独立探针 | 结论 |
|---|---|---|---|
| a) other 0.10 持续 3s → duck 1 / suspend 0 / commit 0；静音 resume 1；随后 owner 新段正常 suspend/commit | `barge-gate.test.mjs:185-213` 通过 | 探针 a：duck 1、suspend 0、commit 0、probe 1、5120 样本、静音后 resume 1、新段 probe 2 并 suspend/commit；**注意 resume 实际在 3240ms（探测解析时）已触发，非静音时** | ✅ 功能通过；M2 时序偏差 |
| b) owner 0.90 → 500ms suspend、再 2s commit | `:215-237` 通过 | 探针 b：suspend@3560（560ms 步进内）、commit@5560（+2000ms） | ✅ |
| c) 无 provider/抛错/reject/永不 resolve（超时）→ 旧 suspend/commit | `:239-320` 通过 | 探针 c：5 类 + timeout（150ms 定时器）全部 suspend/commit、resume 0、probe 1 次/段 | ✅ |
| d) other+wakeWord true → suspend/commit | `:322-335` 通过 | 探针 d：通过 | ✅ |
| e) enabled=false → 不 probe、仍 suspend/commit | `:337-353` 通过（仅显式 config 注入） | 探针 e（显式）/i3（fetch 返回 false）：probe 0、旧行为；**i4 fetch 失败仍 probe（H2）** | ⚠️ 仅成功路径；失败路径 H2 |
| f) 旁人说 other 后阿澈静音新段 owner → 正常 suspend/commit | `:392-416`（g 用例）通过 | 探针 a 后半、g：通过 | ✅ |
| g) 非播放态不 probe；关闭/清理不泄漏定时器 | `:355-390`（非播放/短 300ms）+ `:418-433`（close 清定时器）通过 | 探针 g（非播放 0 探测 0 事件）、h（解析后/close 后 activeTimers=0，无新增回调）、f（240ms 不探测 backchannel resume）通过 | ✅ |
| 回归全量 919/918/1 skip/0 fail | 实测一致（见 §3） | — | ✅ |
| 负控 a/b/c | 仓库测试三组均真红（见 §4） | 隔离副本与真实文件各跑一遍一致 | ✅ |

## 3. 独立验证结果

| 项目 | 结果 |
|---|---|
| 定向 `node --test tests/barge-gate.test.mjs tests/barge.test.mjs tests/config.test.mjs tests/m5-wiring.test.mjs tests/playback-client.test.mjs tests/addressee-wiring.test.mjs tests/addressee.test.mjs tests/interjection-order.test.mjs tests/speech-wiring.test.mjs` | **199 tests / 199 pass / 0 fail / 0 skip**（6853.5ms） |
| 全量 `node --test tests/` | **919 tests / 918 pass / 1 skip / 0 fail / 0 cancelled / 0 todo**（50668.99ms）；日志 `%TEMP%/m7-stage1-full-test.txt`；单次运行未遇 flake |
| 独立探针 `dsh-plugin/lysmor-companion/.out/rev-m7-1/probe.mjs`（结果 `.out/rev-m7-1/probe-result.json`） | **46/46 pass**（含对 H1/H2/M2 的观察性断言：i1/i4 复现 bug，i2/a 记录提前 resume） |
| 范围核对 | `git diff --name-only` 仅 `src/client.js`、`src/config.js`、`tests/config.test.mjs`、`tests/index.js`；新增未跟踪 `tests/barge-gate.test.mjs`；`src/barge.js` 无改动；`createBargeLocal` 无 diff |

### 3.1 独立探针关键实测（真实 `onMessage` + 真实 `src/barge.js` 状态机，VM 执行 client.js 原片段）

- **a**：other(0.10) 连续 voiced 3s：事件 `duck@3000`、`resume@3240`（探测解析即恢复）、无 suspend/commit；probe 1 次、5120 样本（320ms@48k→16k）；静音后 resume 仍为 1；新段 owner(0.90)：`duck@6280`、`suspend@6840`、`commit@8840`，probe 累计 2 次。
- **b**：owner 0.90：`duck@3000`、`suspend@3560`（560ms）、`commit@5560`（+2000ms），resume 0。
- **c**：无 provider / 同步 throw / reject / 非法字符串 / 越界 1.5 / 永不 resolve（150ms 假定时器）：均 `duck→suspend→commit`，resume 0，probe 每段 1 次；永不 resolve 时 suspend 在 pending 暂存（0 次），触发定时器后应用 suspend，随后 commit。
- **d**：`{ownerScore:0.10, wakeWord:true}` → suspend/commit，probe 1 次。
- **e**：显式 config `bargeGate.enabled=false` → probe 0，旧 suspend/commit；fetch 返回 `{enabled:false}`（i3）同样 probe 0、旧行为。
- **f**：3 帧×80ms=240ms <300ms → probe 0、`duck@3000`、`resume@3240`、barge 回 idle。
- **g**：非播放态 20 帧 voiced → probe 0、barge 事件 0。
- **h**：probe 快速解析后 activeTimers=0；pending 时 1 个定时器；close 后 0；fireTimers 后无新增回调（事件数不变）。
- **i1（H1 复现）**：provider other，`/config` deferred 挂起；voiced 至 8 帧（t=3560）时 base 已 `onBargeSuspend`（事件 duck,suspend；probe 0，`speech.ducking=true`）；此时 resolve config `{bargeGate:{enabled:true}}`，下一帧启动探测并判 other：`cancelOther` 因 `wasSuspended=true` 跳过 `onBargeResume`，事件仍只有 `[duck,suspend]`、`ducking=true`；静音 3 帧后仍 `ducking=true`、`resume=0`（TTS 卡在 suspend/duck 静音冻结态）。
- **i2**：config 在 suspend 前（3 帧后）返回，下一帧门控激活并探测 other：事件 `duck@3000`、`resume@3240`（探测解析立即 resume），无 suspend/commit；resume 早于 base 本应 emit suspend 的 3560ms。
- **i4（H2 复现）**：`/config` reject（模拟失败/非 JSON/超时），即使意图为 disabled，`bargeGateEnabled` 仍默认 true；下一帧 probe 被调用 1 次，判 other 后同样进入 `ducking=true`、无 resume 的卡死态。
- **i5**：config 返回 `rejectThreshold:0.8, probeTimeoutMs:120`，provider 返回 0.70 → 判 other（suspend 0/commit 0），定时器延迟 120ms（记录 `delays=[120]`）。
- **i6/i7**：每个引擎创建请求 `/config` 1 次（非每帧）；第二个引擎再请求 1 次（无缓存）；全程非播放也会在创建时请求 1 次。
- **pending-other**：显式 config、probe 挂起；10 帧后 suspend 暂存（0 suspend/commit/resume）；resolve other → 丢弃 pending，resume 1 次，suspend/commit 0，activeTimers=0。
- **pending-silent**：suspend 暂存后静音帧 → base resume → onBargeResume 1、barge.reset、resetGateSegment 清 pending/timer；随后 resolve probe 被 token 丢弃，无额外事件。
- **pending-owner**：暂存 suspend 后 resolve owner → 应用 suspend 1 次（不重复），后续帧 commit 1 次，resume 0。
- **suppressOther/ASR**：other 段 20 帧 voiced（duck 1/suspend 0/commit 0/resume 1）后 12 帧静音：VAD 仍产出 final，`postAsr` 收到 `isFinal:true` 且 audio 非空；门控未影响 ASR 分段。

## 4. 负控复核（真做→跑 `tests/barge-gate.test.mjs`→恢复→sha256→重跑绿）

为同时满足“真做并恢复”与“只读审查”的并发安全，做了两套：① 在 `.out/rev-m7-1/neg-control/` 隔离副本（`src/` + `tests/barge-gate.test.mjs`）上变异；② 在真实 `src/client.js` 上用 try/finally 备份/变异/恢复，并逐次核对 sha256。两套结果一致：

| 用例 | 变异（真实文件） | 原 sha256 → 变异 sha256 | 结果 | 恢复后 sha256 | 恢复后重跑 |
|---|---|---|---|---|---|
| a) other 判定改 owner | `if (raw <= th) return 'other'` → `'owner'`（client.js:843） | `2B96DEFB...41247` → `047BB880...5542` | EXIT=1：9 tests / 7 pass / **2 fail**（`not ok 2` 用例 a、`not ok 8` 用例 g） | `2B96DEFB70F6EF6242F9E04B425D4DF816BC18F21335C2E75EDF24FC35941247` ✅ | 9/9 pass |
| b) timeout/异常当 other | `if (!res || res.kind !== 'value') return 'unknown'` → `'other'`（client.js:836） | `2B96DEFB...41247` → `3C8ED4AE...8D08` | EXIT=1：9 tests / 8 pass / **1 fail**（`not ok 4` 用例 c） | `2B96DEFB...41247` ✅ | 9/9 pass |
| c) 去掉 enabled 检查 | 删除 `if (!bargeGateEnabled) return`（client.js:886） | `2B96DEFB...41247` → `601EC813...232A` | EXIT=1：9 tests / 8 pass / **1 fail**（`not ok 6` 用例 e） | `2B96DEFB...41247` ✅ | 9/9 pass |

- 原文件 sha256 前后完全一致：`src/client.js 2B96DEFB...41247`、`src/config.js 916AA5A5...9685C`、`src/barge.js 23001730...2AF0`、`tests/barge-gate.test.mjs 14005320...9A5`、`tests/config.test.mjs 1343FC03...EA95`、`tests/index.js D35B1FAA...D26D`；恢复后 `node --test tests/barge-gate.test.mjs` **9/9 pass**。
- 负控日志：`.out/rev-m7-1/real-baseline.txt`、`real-neg-a-other-to-owner.txt`、`real-neg-b-timeout-error-to-other.txt`、`real-neg-c-remove-enabled-check.txt`、`real-restored.txt`（隔离副本日志同名在 `neg-control/`）。

## 5. 测试质量审查（tests/barge-gate.test.mjs、config.test.mjs）

**做得好的部分**：
- 不是源码字符串假测试：`barge-gate.test.mjs:24-25` 从真实 `src/client.js` 切出 M5 pure logic + worklet engine 片段，`:96` 在 VM 中执行真实 `createWorkletVadEngine`；`:10` 使用真实 `src/barge.js` 的 `createBargeMachine()` 驱动 `onMessage`，断言回调事件与 barge 状态。
- 假时钟确定性：`:46-60` 自行维护 timers Map，`fireTimers()` 手动触发；`tick()`（`:146`）用 `setImmediate` 冲刷微任务；不依赖真实墙钟，测试 c5 的 timeout 路径确定。每个用例新建 harness，无跨用例全局污染；大多数分支调用 `ctrl.close()`。
- 配置测试适配合理：`config.test.mjs:284-293` 只剥离 `bargeGate` 比较 core，其余字段仍全量 `deepEqual` 到 `ADDRESSEE_DEFAULTS`，并单独断言 `bargeGate` 默认值与新增缺省/脏值/布尔归一/引用隔离测试（`:324-357`），未放松原有断言。

**缺口与弱断言**：
1. **生产 `/config` 路径零覆盖**：`makeHarness` 的 sandbox（`:62-94`）没有注入 `fetchJson`/`API`，`client.js:771-784` 的 fetch 分支在测试中因 `typeof fetchJson !== 'function'` 从不执行；因此 H1（晚返回卡死）、H2（失败仍探测/忽略 disabled）、pending 窗口旧打断均未被测试发现。
2. **pending→other / pending→silent 未覆盖**：仓库测试只覆盖 pending→timeout→unknown（c5）与直接 other（a），未覆盖设计 §客户端数据流 4 的“pending 期间解析 other 丢弃 pendingEvent 并取消”与“pending 期间静音 resume 清 pending”。独立探针验证这两条当前实现正确，但缺回归保护。
3. **测试 a 的 resume 断言不钉时序**：`barge-gate.test.mjs:194-201` 只在 3 帧静音后断言 `resume===1`，未断言 3s voiced 期间 `resume===0` 或 resume 触发时刻；实际实现于 `3240ms`（探测解析）即 resume（探针 a/i2），测试无法区分“静音后 resume”与“提前 resume”。
4. **定时器清理仅测 close**：测试 h（`:418-433`）只验证 pending 时 1 个定时器、close 后 0；未验证 probe 正常解析后 timer 清 0、silent 复位清 timer、cancelOther 清 timer（独立探针已补验通过）。
5. **弱源码断言**：测试 h（`:171-183`）仅 `engine.includes(...)` 字符串检查，无法防止注释/死代码满足；作为 smoke 可接受，但不能替代行为测试。
6. **suppressOther 不影响 ASR** 未在仓库测试断言（独立探针已验通过：suppress 期间 postAsr final 正常）。

## 6. 问题清单（按严重度；行号基于当前工作树）

### High（需修后才能 pass）

**H1｜High｜`/config` 晚于 suspend 返回/失败时，other 判定使 TTS 卡在 suspend/duck 静音冻结态，且永不 resume**
- 位置：`dsh-plugin/lysmor-companion/src/client.js:770-784`（异步 fetch + `gateConfigPending`）、`:846-860`（`cancelOther` 第 851 行 `if (!wasSuspended && wasDucked)`）、`:885`（pending 阻塞探测）、`:1050-1070`（pending 期间仍按旧路径调用 `onBargeSuspend/Commit`）。
- 事实/证据：独立探针 i1（真实文件副本/VM 执行原片段）：`/config` 挂起期间 voiced 到 8 帧时 base 已 `onBargeSuspend`（`events=[duck,suspend]`，`speech.ducking=true`）；随后 config resolve `enabled=true`，下一帧启动探测并返回 other(0.10)，`cancelOther` 因 `suspended===true` 跳过 `onBargeResume`，`barge.reset()` + `suppressOther=true`；静音帧只 `resetGateSegment()`，`SPEECH` 仍保持 `ducking=true`/AudioContext suspended/gain 0，无任何 `onBargeResume`/commit/stop；TTS 一直静音卡住直到下一次 owner commit 或 stop。i4（fetch reject 后同样进入门控）也复现同一卡死。
- 必需修法（至少其一，建议同时做）：
  1. **首选**：删除引擎内 `/config` 异步拉取；由 `startVad` 用已有的 `/voice/status` 同步注入配置（见 M1 修法），使门控从第一帧起状态确定，不存在“中途激活门控”路径；
  2. `cancelOther` 在 `wasDucked || wasSuspended` 时都调用 `onBargeResume`（仅当音频已 stop 时跳过），保证任何晚到的 other 判定都恢复音量/播放；
  3. 若保留异步配置，config 到达时若 base 已 suspend/commit 或 gate 状态非初始，不得启动本段探测（可丢弃本段 gate，等静音后的新段再启用），并在 `resolveGate`/`cancelOther` 前断言/处理已 suspended 状态。
- 回归测试：注入 deferred `fetchJson` 的 VM 测试，在 base suspend 后 resolve config + provider other，断言最终不处于静音态（`onBargeResume` 被调用 1 次或不会先 suspend）；fetch reject 后同测。

**H2｜High｜配置读取失败/晚注入时忽略 `bargeGate.enabled=false`，仍探测并门控，违反 enabled 关闭契约**
- 位置：`client.js:725`（`bargeGateEnabled` 默认 true）、`:770-784`（仅创建时 provider 存在才 fetch；`.catch` 只置 `gateConfigPending=false`，不标记配置不可用/禁用）、`:886`（`if (!bargeGateEnabled) return` 只在显式读到 false 时生效）。
- 事实/证据：独立探针 i4：provider 存在、`/config` reject（模拟失败/超时/非 JSON），`bargeGateEnabled` 仍默认 true，下一帧 `probe` 仍被调用 1 次并进入门控（other 时抑制 suspend/commit）；若服务端配置为 `addressee.bargeGate.enabled=false` 而请求失败，实际行为是“启用”，与设计“门控仅在存在 provider 且 enabled=true 时生效；无 provider/关闭 → 与旧路径完全一致”矛盾。另：provider 若在引擎创建后才挂到 `window.__lysmorSpeaker`（`:771` 只在创建时检查），`/config` 永不请求，默认 true/0.45/150 生效，同样忽略 disabled 配置。
- 必需修法：
  1. 与 H1 同源：同步注入配置（`/voice/status` 扩展或 `startVad` 传入 `addressee`），保证 `enabled/rejectThreshold/probeTimeoutMs` 在任何帧前已确定；
  2. 若保留异步读取：失败/非 JSON/超时应将门控按“配置不可用”处理为**关闭（旧路径，不探测）**而非默认启用；并给 fetch 加超时（AbortController）与关闭时 abort；
  3. 处理 provider 晚注入：在 `getSpeakerProvider()` 首次变为可用时再取配置（或要求 provider 在引擎创建前注入并写明契约），不能在未知 enabled 时默认启用；
  4. 增加测试：fetch reject/超时 + 服务端配置 disabled → 断言 `probe` 调用 0 次、旧 suspend/commit；provider 晚注入同样断言。

### Medium

**M1｜Medium｜引擎内异步 GET 整份 `/config` 是设计外路径且重/无超时/无缓存；pending 窗口门控失效**
- 位置：`client.js:770-784`；服务端 `index.js:3496-3507`（GET `/config` 返回完整 `config/meta/fishSync/hostModels/configPath`，`await listHostModels()`）、`index.js:3470-3480`（逐个 `await llm.listModels`）。
- 事实：`/config` GET 响应已 `redactSecrets` 脱敏且过 `guardRoute`（未发现泄漏/越权），但每次 `startVad` 创建引擎都拉整份配置（探针 i6：每引擎 1 次、第二引擎再 1 次、无缓存；i7：非播放也拉）；`fetchJson` 无超时；`listHostModels` 依赖宿主 LLM 服务可能慢/挂起。`gateConfigPending` 期间 `maybeStartGateProbe` 直接 return（`:885`），而 `onMessage` 仍走旧 barge（`:1057-1064`），因此首段旁聊仍会 suspend/commit（目标未达成），挂起则整通门控失效。
- 必需修法：改为从 `startVad` 已拿到的 `/voice/status` 注入：扩展 `index.js:4323-4328` 的 `/voice/status` 返回 `{addressee:{speaker:{probeTimeoutMs, rejectThreshold}, bargeGate:{enabled}}}`，在 `client.js:4438-4445` 传入引擎（如 `addressee`/`config` 选项），删除 `client.js:770-784` 的 `/config` 请求。若确需独立拉取：改用轻量只读端点（只回 addressee 三项）、按会话/配置版本缓存、短超时（如 200–300ms）+ close abort，且不得在配置未就绪时假定启用。

**M2｜Medium｜`other` 判定后立即 `onBargeResume`（~320ms），偏离设计“suspend/commit 到达时取消”的时序；测试 a 未钉住**
- 位置：`client.js:861-868`（`resolveGate` 在 verdict==='other' 时立即 `cancelOther()`）、`:846-860`；对照设计 `docs/research/2026-12-18-m7-improvements-design.md:23`（“suspend/commit 到达时…若 gate='other' → 执行取消：若尚未调用过 suspend（只 duck 过）则调用 onBargeResume”）及验收 a（“静音后 onBargeResume 1 次”）。
- 事实：独立探针 a/i2：other 判定在 4 帧（320ms）解析后，`onBargeResume` 立即于 `t=3240` 触发；base 本应在 `t=3560` 才 emit suspend；resume 在旁人说仍持续（至 6040ms）时已恢复音量。功能上“不打断”成立（无 suspend/commit），但比设计事件时序提前约 320ms；仓库测试 a（`:194-201`）只在静音后计数 `resume===1`，未断言 voiced 期间为 0 或 resume 时刻，因此无法发现。
- 必需修法：二选一并保持一致：① 按设计在 `resolveGate('other')` 只置 `gate='other'` 不立即取消，等 base 发出 suspend/commit 时由 `handleBargeEvent`（`:932`）触发 `cancelOther`（仍保持“不调用 suspend/commit”）；或 ② 明确接受“解析 other 即恢复音量”，同步修订设计文档与验收 a 措辞，并在 `barge-gate.test.mjs` 增加时序断言（voiced 期间 resume 0、suspend 时刻 resume 1 或立即 resume 的明确断言）。

**M3｜Medium｜barge-gate 测试未覆盖生产 `/config` 路径、pending 竞态与若干回归点**
- 位置：`tests/barge-gate.test.mjs:62-94`（sandbox 无 `fetchJson`/`API`）、`:185-213`（a 未测 resume 时序）、`:239-320`（c 未测 pending→other / pending→silent）、`:418-433`（只测 close 清 timer）。
- 必需修法：在 VM harness 注入可延迟/拒绝的 `fetchJson` 与 `API.config`，补测：① config pending 期间旧打断与晚返回（H1 回归）；② config reject/非 JSON + 配置 disabled（H2 回归）；③ pending→other 丢弃 pending + resume 一次；④ pending 期间静音 resume 清 pending、晚 probe 忽略；⑤ probe 快速解析后 `activeTimers()===0`、silent/cancelOther 清 timer；⑥ suppressOther 期间 ASR final 仍触发；⑦ resume 时序（M2）。

### Low

**L1｜Low｜`config.js DEFAULTS.addressee.bargeGate` 与 `turn/addressee.js ADDRESSEE_DEFAULTS` 双默认源，测试以剥离字段适配**
- 位置：`src/config.js:53,194,224,301-310`；`src/turn/addressee.js:7-20`；`tests/config.test.mjs:284-293`。
- 说明：本阶段未改 `addressee.js` 合理，测试仍对 core 全量 deepEqual 并单独断言 bargeGate，未削弱其它断言；但 `ADDRESSEE_DEFAULTS`/`cloneDefaults()`/`mergeConfig()` 不含 `bargeGate`，任何未来复用该默认对象的代码会漏掉该字段，且双源需人工同步。建议：在 `ADDRESSEE_DEFAULTS` 增加 `bargeGate: Object.freeze({enabled:true})`（或在 addressee.js 注释标明 config-only），随后恢复测试全量 `deepEqual(DEFAULTS.addressee, ADDRESSEE_DEFAULTS)`；至少保留现有单独断言。

**L2｜Low｜`classifyGateResult` 接受 `v.score` 兜底（`client.js:840`），与设计/Stage 3 契约 `ownerScore` 不一致**
- 说明：若 provider 返回非约定形状但带 `score`，会被当作有效分数判 owner/other；建议只接受 `ownerScore`（或显式文档化兼容 `score`），并对未知字段形状按 `unknown` 处理，避免未来 provider 字段漂移被静默误判。

**L3｜Low｜`downsampleTo16k` 抛错时回退把未降采样的 `merged` 数组传给 provider（`client.js:895`）**
- 说明：`gateSampleRate` 已在创建时校验为正有限数，正常不可达；但若将来 `resampleLinear` 因其他原因抛错，会把 48k 样本当 16k 传给 provider（错误时长/内容）。建议 catch 后直接返回/置 gate='unknown' 不探测，或重采样失败视为 unknown。

**L4｜Low/信息｜范围与卫生**
- `startLegacy`（`client.js:4375-4432`）无说话人门；本阶段设计仅要求 `createWorkletVadEngine`，属可接受范围限制，但应在文档/后续阶段明确旧路径不门控；
- `handleBargeEvent:932` 的 `if (gate === 'other') { cancelOther(); return }` 在当前 `suppressOther` 跳过整段帧的路径下实际不可达（死分支），可保留作防御但注释说明；
- `close` 后未 resolve 的 provider promise 仍持有引擎闭包（定时器已清、无回调，探针 h 验证），若 provider 永不 settle 会有每引擎一份闭包滞留；可在 close 时用已关闭标志让 promise 尽早可回收（无实际功能问题）。

## 7. 结论与建议下一步

- **结论：needs_revision**。H1/H2 必须修复；建议按 M1 把配置改为同步注入（扩展 `/voice/status` + `startVad` 传入），同时修 `cancelOther` 的 resume 条件、M2 时序（或同步修订设计/测试）、补齐 M3 测试；L1–L4 可随修顺手处理。
- 修复后复审需重跑：定向 199、全量 919、独立探针（含 config pending/reject/晚返回场景）与三组负控；重点确认“other 判定在配置慢/失败/晚注入时既不误 suspend/commit，也不会把 TTS 卡在静音态，且 disabled 时绝不调用 provider”。

## 8. 附件（审查产物，均在 `.out/rev-m7-1/`，未入 git）

- `probe.mjs`：独立 VM 探针（46 项断言，覆盖 a–i、pending 竞态、suppressOther/ASR、配置读取路径）。
- `probe-result.json`：探针输出（46/46 pass；含 H1/H2/M2 观察项）。
- `backup-client-real.js`：负控前 `src/client.js` 备份（sha256 `2B96DEFB...41247`）。
- `real-*.txt`：真实文件负控与恢复后日志；`neg-control/`：隔离副本负控目录。
- 全量测试日志：`%TEMP%/m7-stage1-full-test.txt`。
