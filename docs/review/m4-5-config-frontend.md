# M4-5 审查报告：配置 schema v4 迁移 + 前端接线/健康面板 + 视频页 live2d 适配器与 moodface
> **文档状态：review（审查/验收记录，非规范）** · 主题归口与最终状态见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)

- 审查时间：2026-12-17 22:38–22:55（Asia/Shanghai）
- 审查者：rev-m4-5
- 审查对象：`dsh-plugin/lysmor-companion/src/config.js`（677 行）、`src/client.js`（3754 行）、`code/video/static/live2d/live2d.js`（528 行）、`code/video/static/live2d/moodface.js`（334 行）、`tests/config-v4.test.mjs`（15 例）、`tests/m4-frontend.test.mjs`（17 例）、`tests/index.js`
- 设计依据：`docs/research/2026-12-17-system-refactor.md` §3.9（618–638）、§5.9（1005–1021）、§5.10（1023–1038）、§5.11（1040–1056）、§7.3（1137–1145）、§8 S-17/S-32/S-34/S-35（1211、1241–1244）；`docs/review/m4-4a-presence.md` F-1..F-4
- 约束遵守：除本报告与审查临时目录 `.tmp-m4-5-review/` 外未留下任何改动；未提交 git；未修改 `src/index.js`、`src/sys/health.js`、`src/host/middleware.js`、`tests/sys-health.test.mjs`、`tests/auth-guard.test.mjs`（这些仅作只读核对）。三组变异均在 `finally` 中恢复原字节并复核 SHA256。

## 结论：needs_revision

M4-5 的主干目标已经落地并通过独立探针：schema v4 的默认值、纯迁移、备份/写回/失败回退/幂等、新字段归一全部符合 §3.9/§7.3；client 的 F-1（priority 默认 2、保留 0、无 `|| 3`/`motion(action,0,3)`）与 F-2 的拒绝可见记录（Promise false / reject / 同步 throw）已生效；健康卡片能按真实 `/sys/health`/`/outbox` 形状渲染四态、held、failedFaces、skippedChecks、warnings，失败显示「健康状态不可用」；主视频页已通过适配器进入 hook 模式，600ms 周期清写已删除。但 rev-m4-4a 明确以「关闭 F-1/F-2 及 F-3/F-4 集成项」为转 pass 条件，实测仍有：

1. **F-3 仍部分关闭**：`live2d2.js`（`widget2.html` 陪玩窗口）仍把裸 coreModel 交给 moodface，实测进入 static，S-33 的 hook/override 覆盖只到主视频页。
2. **F-4 仍部分关闭，且真实运行时 override 不生效**：`EXPR_OVERRIDES` 8 个键与 `EXPRESSION_PRESETS` 的 override 声明逐项一致，但 moodface 实际从 `/api/mood` 轮询到的 `want` 是 `exp04_blush` 等 `exp*` 名（或空串），与 override 表的情绪名键（sad/low/sleepy/tired…）不相交；探针实测 `sad` 的 look=blend 得 0.2，而真实会出现的 `exp08_worry` 得 0.4（未抑制）。且仍是手抄表/复刻逻辑，不是共享构建。
3. **§5.11-4/S-37 面板「最近 5 条打点」未按字面实现**：`/sys/timings` 只返回 `{ok,count,stages,context}` 的分阶段聚合，客户端把它解析成「前 5 个 stage 的 last ms」，`at` 恒为 `—`，没有最近 5 条样本时间戳，也没有 p50/p95；标题仍写「最近 5 条」。`/voice/timings` 与 `/sys/timings` 是同一 handler、同形状，回落后不会得到更细的数据。

其余 F-1/F-2 关闭，健康卡片/held 回退与通话线提示的接线经 VM 渲染与函数探针成立；真实浏览器/DSH 页面/真实模型仍未验证，`lib/` 尚未重建（按约定由 lead 统一做）。

## 1. 必跑测试结果

环境：Node v22.23.4，工作目录 `D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion`。

| 命令 | tests | pass | fail | skip | 备注 |
|---|---:|---:|---:|---:|---|
| `node --test tests/config-v4.test.mjs tests/m4-frontend.test.mjs tests/config.test.mjs tests/live2d*.test.mjs tests/presence.test.mjs` | 81 | 81 | 0 | 0 | 变异恢复后复跑仍 81/81；其中 config-v4 15、m4-frontend 17 |
| `node --test tests/` | 717 | 716 | 0 | 1 | 49.39s；before-mutation 基线，含 `tests/index.js` 已登记的 config-v4/m4-frontend；1 skip 为既有平台跳过 |
| `node --test tests/config-v4.test.mjs tests/m4-frontend.test.mjs`（恢复后） | 32 | 32 | 0 | 0 | 变异脚本 postRestore 实测 |

测试入口：`tests/index.js:80-81` 已登记 `config-v4.test.mjs` 与 `m4-frontend.test.mjs`，全量命令确实包含新用例（不是只跑了 glob 顶层）。

## 2. 基线 SHA256 与恢复校验

| 文件 | 原始 SHA256 |
|---|---|
| `dsh-plugin/lysmor-companion/src/config.js` | `47810db3cca414f7ffd8e2ac5a54b4442a4ab5b0021b96f635c55fd719d24722` |
| `dsh-plugin/lysmor-companion/src/client.js` | `d75b340f2af2faaac149442c1a1ac6aaa27636ea7390bfca0117ae3f4b14fb03` |
| `code/video/static/live2d/live2d.js` | `01d232e9efe6ddb80f3b1bfb35fc8ee6d5751f3c9d627bdb34d3f8894cf56b93` |
| `code/video/static/live2d/moodface.js` | `d127c5c351b6c4b9db4b3bb80a745f58d653a271a7319ec07e967982b8c6984f` |
| `dsh-plugin/lysmor-companion/src/presence/expression.js` | `a6a4899398ce0ebbd85cddb1cf2f65fa2ad25b2b7654f1c7c58b54e2f60b3d9b` |

三组变异恢复后 SHA 与上表逐字节一致（见第 5 节）；审查结束时真实用户配置也未改动（只读 hash 见 3.1）。

## 3. 独立探针结果

探针脚本与原始 JSON 均在 `.tmp-m4-5-review/`：`probe-config.mjs`/`config-probe.json`、`probe-client.mjs`/`client-probe.json`、`probe-live2d.mjs`/`live2d-moodface-probe.json`、`probe-shapes.mjs`/`shape-probe.json`。

### 3.1 config（149/149 断言通过）

- **DEFAULTS 逐项对照 §3.9**：`schemaVersion=4`；`voice.asr` 的 mode=final/preview=false/previewMinMs=400/reopenMs=800；`voice.tts` 的 concurrency=2/cacheSize=64/fallback=['mimo','text']；`voice` graceMs=200/splitMinFirst=8/splitMaxFirst=60/splitRest=32；`gate` enabled=true/modelBudgetMs=250/minConfidence=0.6/defaultRoute='work'；`talk` enabled=false/carrier='probe'/maxTokens=160/firstAudioBudgetMs=1200；`interrupt` levels=['L1','L2','L3']/bargeCancels=false；`progress` nudgeAfterMs=20000/nudgeEveryMs=30000/nudgeEnabled=false；`memory` statusFilter='active'/recallFormula='v2'/writerStrict=true；`presence` defaultPriority='normal'/expressionHook=true；`obs` timings=true/events=true/sampleRate=1.0。全部与设计一致，旧字段与额外既有字段（gate.modelEnabled、context、playback、voice.enabled 等）保留。
- **migrateConfig 纯函数**：无版本→migrated=true/fromVersion=0/schemaVersion=4；v3→migrated=true/fromVersion=3/schemaVersion=4；v4→migrated=false/fromVersion=4 且仍归一/补齐；版本字符串 '3'、非法 'v3'、null 均符合预期。入参深度不变（含嵌套数组/对象）；旧字段、未知键、显式旧值保留；返回数组不共享 DEFAULTS 引用。
- **normalizeConfig 新字段**：数值表 `voice.tts.concurrency` 0→1/99→4、`cacheSize` 0→1/12.7→13/'abc'→64、`asr.previewMinMs` -5→0/999999→10000/'abc'→400、`reopenMs` -100→0/999999→30000、`obs.sampleRate` 2→1/-0.2→0/'x'→1、`gate.modelBudgetMs` 5→10/5000→2000、`minConfidence` -1→0/2→1、`talk.maxTokens` 0→16/9999→1000、`firstAudioBudgetMs` 1→200/99999→10000、`progress.nudgeAfterMs|nudgeEveryMs` 0→1000/9e9→600000 全部夹紧/取整/回落默认并带 fixes。布尔表 9 个新字段（含既有的 asr.preview、writerStrict、expressionHook、obs.timings/events、gate.enabled、talk.enabled、progress.nudgeEnabled、interrupt.bargeCancels）对 'false'/'0'/0/'' → false，'yes'/1/'true' → true；合法布尔无 fixes。
- **子进程/临时 LYSMOR_COMPANION_DIR 磁盘场景**（每场景独立子进程，避免模块级 CONFIG_DIR 固化）：
  - 无 schemaVersion 旧文件（CRLF、自定义旧字段 `legacyField`/`interrupt.bargeCancels`、旧 `voice.asr.language`/`tts.fallback`）：`loadConfig` 返回 v4 合并配置并保留旧值/旧字段；磁盘 `schemaVersion=4` 且保留旧字段；`config.json.bak` **逐字节等于旧文件**（sha256 相同，含 CRLF 与末尾换行）；fault=null；无临时文件残留。
  - schemaVersion=3 旧文件（含 `old` 未知键、既有 previewMinMs/cacheSize）：迁移 v4、旧值保留、磁盘 v4、`.bak` 逐字节等于旧文件、fault=null。
  - 损坏 JSON：不抛错，返回 DEFAULTS v4，fault `{ok:false,stage:'parse'}`，`config.json.corrupt.bak` 等于损坏原文且原 `config.json` 未被覆盖。
  - 备份失败（令 `config.json.bak` 为目录）：不抛错，返回内存迁移 v4（自定义 topP 保留、新默认齐全），原 config.json 逐字节不变，fault `stage:'migrate-backup'` + warning。
  - 写回失败（令 `config.json.tmp-<pid>` 为目录）：不抛错，返回内存迁移 v4，fault `stage:'migrate-write'`，原 config.json 不变，`.bak` 已生成且等于原文件；再次 loadConfig 仍保留原文件并返回迁移结果。
  - `saveConfig`：新文件写入 `schemaVersion:4`、补默认、保留未知键/旧键、无 lock/tmp 残留；覆盖旧 v3 文件时盘上为 v4、旧键/旧值保留、`.bak`=覆盖前旧文件原文。
  - 缺文件：返回 DEFAULTS v4，fault=null，不创建目录/文件。
  - 幂等：首次迁移后把 `.bak` 改成 sentinel，再 `loadConfig` 不重写 bak（sentinel 保持）、磁盘字节不变、fault=null、无新临时文件。
- **真实用户配置（只读）**：`C:\Users\Administrator\.dsh\lysmor-companion\config.json` 存在，1516 字节，SHA256 `28e8efb23b3059f987a7f8dc8902a15d5ee27135e414ff51168387c35559b571`，mtimeMs `1797488225438.6858`，**无 schemaVersion**（顶层键 model/bridge/panels/proactive/voice/art），属旧版。目录已有 `.bak`（1472 字节）。本次只读未调用真实路径的 loadConfig，审查前后 hash 未变。用纯 `migrateConfig` 对其解析结果预测：首次真实 `loadConfig` 将 `migrated:true, fromVersion:0`，把原 1516 字节原样写入 `config.json.bak`（覆盖现有 1472 字节 bak），再以 tmp+fsync+rename 写回 v4 配置：保留全部旧段/旧值（含 voice.enabled=true、provider/model、桥接与语音已配置值/API Key 等），补齐 schemaVersion 以及 voice.asr 新字段、voice.tts 新字段、gate/talk/interrupt/progress/memory/presence/obs 全段（及既有 context/playback 默认），成功则 fault=null；第二次 load 不再改写/不再覆盖 bak。注意：目前实际磁盘仍是旧配置，且 `lib/config.js` 未重建，故现有部署尚未发生迁移。

### 3.2 client（37/37 断言通过；VM + 迷你 React hooks 真实渲染 SystemView）

- **静态**：`Number(item.priority) || 3` 与 `model.motion(action, 0, 3)` 均不存在；两处默认 2 表达式与 `live2dInvokeMotion(model, action, 0, pr)` 存在；priority 上下文无 `|| 3`；`HER_CTL.notice = markMsg` 接线存在（`client.js:3322`），拒绝时调用 `markMsg('动作被模型拒绝：...')`。
- **motion VM**：`op:motion` 缺省 priority→2、显式 0 保留、显式 3 保留；`op:action` 缺省→2、显式 0 保留；全部调用 `model.motion(group,index,priority)` 参数正确。边缘观察（非 S-32 要求）：`null`→0、`''`→0、`false`→0、`true`→1、-1→-1、9→9、1.5→1.5、NaN→2——与共享 `normalizePriority` 的夹紧/截断并不完全一致（服务端入队已归一，队列生产路径通常安全）。
- **拒绝记录**：
  - `Promise.resolve(false)`：dispatch 缺省 priority=2；微任务后 `__lysmorMotionRejected` 增 1 条 `{group:'happy',index:0,priority:2,reason:'motion-rejected',at:number}`；`console.warn` 有 `motion rejected`；`HER_CTL.notice` 收到「动作被模型拒绝」；同步返回值为 `'motion'`。
  - `Promise.reject(new Error('no such motion'))`：记录 reason 原文、priority 0 保留、notice 触发、无未处理拒绝。
  - 同步 throw：返回 `'unknown'`，记录 priority 2 + reason 'boom'，notice 触发。
  - 数组最多 20 条，丢最旧留最新（25 次→保留 g5..g24）。
  - 观察：同步返回非 Promise 的 `false` **不会**被记录（`live2dInvokeMotion` 只检查 thenable；recorded=false, arrayLength=0），与共享 `recordMotionResult` 对同步 false 的处理不同。
- **健康卡片（node:vm 实际渲染 SystemView，假 React hooks + 可配置 fetch）**：
  - 请求 `/sys/health`；当响应为真实 health service 形状（无 `protocol.held`）时再请求 `/outbox`，合并 `od.protocol` 后在 DOM 文本显示：`degraded · 降级`、`protocolVersion 3`、held 3、`held：3 条 · warn=true · 原因：version；http-5xx`、`failedFaces：memory`、`skippedChecks：voice: disabled、presence: model not installed`、`warnings：degraded: voice...`；badge 的 className tone 对应 warn/bad/mute 均存在（CSS 也定义 ok/warn/bad/mute）。
  - 四态逐一渲染：ok→tone ok +「ok · 正常」；degraded→warn+「degraded · 降级」；failed→bad+「failed · 失败」；unknown→mute+「unknown · 未知」；有 inline `protocol.held` 时不再请求 `/outbox` 并显示 held 2。
  - 失败：`fetch` reject（network down）、非法 status 'green'、`{ok:false,error:'gateway down'}` 三种均显示「健康状态不可用」+ mute「不可用」badge，绝不出现「ok · 正常」，且不请求 `/outbox`。
  - held 回退：`/outbox` 失败但 `health.warnings` 含 `protocol.held.warn: count=7 reasons=version,http-4xx` 时，客户端正则解析出 held 7、warn=true、原因 version；http-4xx；若既无 outbox 也无告警，显示「held：未取到 · warn=false」（诚实，不伪造 0），tone/文本为 unknown 语义。
  - 打点：`/sys/timings` 返回真实形状 `{ok:true,count:7,stages:{tts:{last:40,p50:...},...},context:{}}` + 客户端实际渲染得到表头 `name|ms|at` 与 5 行 `tts|40|—`、`prestep|41|—`、`asr|42|—`、`recall|43|—`、`memory|44|—`：只取前 5 个 stage（不是最近 5 条样本），取 last、at 恒「—」、无 p50/p95。标题写「最近打点（/sys/timings，最近 5 条）」。
  - 回落：`/sys/timings` 返回 ok:false 或 reject 时请求 `/voice/timings`，标题变「最近打点（/voice/timings 回落，最近 5 条）」，行照常显示；两边都失败或空 stages 显示「未采集」。
  - 观察：`Pill` 不转发任意 props，测试里写的 `'data-health-status'` 在真实渲染树中 **0 个节点**带该属性（静态字符串断言为假绿）；badge 视觉/文本仍正确。初次健康请求尚未返回时（loading=true）也会暂显「不可用/健康状态不可用」，无独立「加载中」文案。
- **talk**：`talkStateUnavailable` 对 null、ok:false、unavailable、degraded、enabled+fallback/probes 失败为 true；enabled:false 即使 carrier O4/checks false 也为 false；正常 O1 为 false。静态确认 `API.talkState` 轮询 `fetchJson(API.talkState)` 并写入 `HER_UI.talkUnavailable`，两处通话条（`client.js:3491/3553`）均条件渲染「通话线不可用」。服务端 `/talk/state` 字段（`index.js:4606-4617`）与判定匹配。
- **SystemView 位置**：位于 `PANES` 的 `system`（label「系统」），`PaneBody` 中 `pane==='system'` 渲染；`SystemView` 本质是配置/保存/健康/动作页，健康卡片放这里作为「设置页」合理；但与 §5.10-4 字面「概览只保留健康/通话/记忆三卡片」不同，健康不在概览/此刻页，且页签叫「系统」不叫「设置」，可见性略弱（低）。

### 3.3 视频 live2d.js + moodface（25/25 断言通过）

- **适配器**：`__lysmorCompanionCoreAdapter(model, coreModel)` 在 `internalModel.on` 可用时返回 Proxy：`beforeModelUpdate(fn)` 注册到 `im.on('beforeModelUpdate', fn)`，`on(event,fn)` 只接受该事件（其它事件返回 false），保留 `coreModel` 字段并透传 core 方法（this 绑定正确）。`internalModel.on` 不存在时原样返回旧 `coreModel`。
- **真实库形状核对**：仓库自带 `code/video/static/live2d/lib/index.min.js` 中 Cubism4 InternalModel 继承 EventEmitter（有 `on`）且在 `update` 中 `emit("beforeModelUpdate")` 后调用 `core.update()`/`core.loadParameters()`；适配器注册形状与真实库一致，不是只为假 core 造的入口。
- **hook 模式 VM**：`internalModel.on` 可用 → `__companionMoodfaceMode='hook'`，`listeners.beforeModelUpdate.length===1`，无页面错误。设 `__companionLevel=.4`/`__companionLookParams={ParamEyeBallX:.4,...}`/`__companionSetExpression('exp04_blush')` 后触发 hook：写入顺序满足 `ParamMouthOpenY < PARAM_EXP4=1 < ParamEyeLOpen < ParamEyeBallX`；口型 0.88、look 0.4；`ParamEyeROpen` 同帧写出；不碰 `ParamAngleX`。
- **ticker 协调**：hook 模式 ticker 不写 `ParamMouthOpenY`；提供 look 层时也不写 `ParamEyeBallX/Y`（保留 AngleX/Y、BodyAngleX、Breath）；不提供 look 层时 ticker 写 EyeBallX/Y，而 moodface writeLook 直接 return，无同参数双写；static 模式 ticker 仍写 MouthOpenY/EyeBallX/Y。适配器 `on` 抛错时 moodface 回退 static 且无错误（内部尝试注册两次均被 catch）。
- **回退/静态**：`internalModel.on` 不可用时注册参数严格等于旧 coreModel，mode=static；注册时仅写 `PARAM_EXP*`，timer 无 600ms，interval 仅 tick 的 2000ms（port 8003，port 8005 为 5000）。
- **600ms 删除**：源码 `setInterval` 仅 `setInterval(tick, POLL_MS)` 一处，无 `setInterval(paint,600)`/600ms variant；hook/static VM 定时器均无 600。
- **EXPR_OVERRIDES 逐项比对**（读 `src/presence/expression.js` 真 import 与 moodface VM 内表）：两边键集合均为 neutral/calm/happy/sad/low/sleepy/tired/excited（8 项）；overrideMouth/Eye/Look 模式逐项相等：neutral/calm/happy/excited 全 none，sad/low/sleepy/tired 的 overrideLook=blend、mouth/eye=none；两边均未声明 amount（不影响，因无 blend 的 mouth/eye，look 默认 0.5）。**表声明本身一致**。
- **真实键不匹配**：moodface `EXPR_PARAMS` 的键是 `exp02_three_mouth...exp08_chestnut`（11 个），override 表键是情绪名，二者交集为空；`VIVID_POOLS` 与 `tick()` 的 `want` 均为 `exp*` 或空串（后端 `code/lifeviz/server.py:36-37,107-135,191-217` 实际返回 exp 名）。VM 实测同一 look 参数 .4：`__companionSetExpression('sad')` → `ParamEyeBallX=0.2`（blend 生效），`__companionSetExpression('exp08_worry')` → `0.4`（未抑制，resolveOverride 全 none）。测试通过是因为手动传了情绪名 'sad'，真实轮询路径不会传。
- **widget2 / live2d2.js**：`live2d2.js` 仍 `window.__companionRegisterCore?.(core)`（裸 core），即便 `internalModel.on` 存在也进入 static；`widget2.html` 是 app.js 注释确认的陪玩窗口（8003/8004 用户面），不是死文件。主视频 `index.html`/`preview.html` 用 live2d.js 已适配；`expr-preview.html` 也用 live2d.js。`code/lifeviz/static/index.html` 加载 moodface 但无注册入口（不在本次范围）。
- **其他残余**：hook 模式 moodface 每帧强制写 `ParamEyeLOpen/ROpen`（程序化 4.6s 眨眼），真实库在 emit 之前已执行自带 eyeBlink，钩子写入会覆盖库眨眼（rev-m4-4a F-5 仍未处理）；moodface 与共享 `expression.js` 仍是两套逻辑，客户端面板还有自己的 LIVE2D_PRESETS/表达式钩子。

### 3.4 服务端形状与客户端解析（`probe-shapes.mjs` 全部断言 true）

- 真实 `createHealthService.check()` 返回键：`status, checkedAt, findings, warnings, skippedChecks, failedFaces, protocolVersion, cached`；**无 `protocol`、无 `held` 顶层键**（与 `src/sys/health.js:246-256` 一致）。探针例：status=failed、failedFaces=['memory']、skippedChecks=['voice: disabled','presence: timed out']、warnings 带 `protocol.held.warn: count=3 reasons=version,http-5xx`。
- 真实 `metricsSnapshot()`/`/sys/timings` 返回 `{ok:true,count,stages,context}`；stages[stage]={n,p50,p95,p99,min,max,last}；**无 recent/items 等原始样本数组**（`src/sys/metrics.js:56-80`、`src/index.js:4227-4237`）。客户端 `extractTimings` 对真实响应输出 5 行 `{name,ms:last,at:''}`（前 5 个 stage 键），`recent/items/...` 分支对当前服务端是死代码。
- `/outbox` 返回 `{ok:true,dir,protocol:protocolSnapshot(),...scan}`（`index.js:3306-3312`）；`protocol.held` 含 count/bytes/oldestAt/newestAt/warn/reasons/dead/lastError/...（`index.js:321-343`）。客户端从 `/outbox` 合并 protocol，并在 warnings 中解析 `protocol.held.warn: count=N reasons=...`（~`index.js:587-596` 生成格式），探针解析出 count=3/reasons=version,http-5xx。结论：**可靠但非原子**——正常路径每次健康轮询多一次同守卫的 `/outbox` 请求；/outbox 失败时仅 held.warn 情形可由 warnings 补齐 count/warn/reasons，非 warn 的 count>0 会诚实显示「未取到」。建议服务端在 `/sys/health` 内联 held，去掉双请求/竞态，但当前实现可接受、不冒充绿/零。

## 4. 变异负控记录（真做、真恢复）

脚本：`.tmp-m4-5-review/mutations.mjs`，原始结果：`mutations.json`。每组均先记录原始 SHA，写入变异，运行目标测试，`finally` 恢复原字节，再算恢复 SHA 并比对。

| 组 | 变异（原字符串 → 变异字符串） | 原始 SHA → 变异 SHA | 运行命令 | 结果（exit / tests / pass / fail） | 红掉的用例 | 恢复 SHA / 一致 |
|---|---|---|---|---|---|---|
| a | `config.js` loadConfig 迁移备份路径 `const bakPath = CONFIG_PATH + '.bak'` → `CONFIG_PATH + '.bak2'`（备份路径改错） | `47810db3…d24722` → `9de70224d1e655f5012224e9ec0eece616d0617945c6dfb52258519ea446bf7a` | `node --test tests/config-v4.test.mjs` | exit 1；15/10/5/0 | 9 旧文件迁移 bak、10 v3 bak、12 备份失败 fault/orig、13 写回失败 bak、15 幂等 bak | `47810db3…d24722`，一致 |
| b | `client.js` motion priority 默认 `var priority = Number.isFinite(Number(item.priority)) ? Number(item.priority) : 2` → `var priority = Number(item.priority) || 3` | `d75b340f…14fb03` → `d65417feca00a76db640b65a7e3e5be5f0982bda7bea87d04561b532f41b9acb` | `node --test tests/m4-frontend.test.mjs` | exit 1；17/13/4/0 | 1 静态旧 ||3、2 缺省/0、5 reject priority0、6 同步 throw | `d75b340f…14fb03`，一致 |
| c | `code/video/static/live2d/live2d.js` 注册 `window.__companionRegisterCore?.(__lysmorCompanionCoreAdapter(model, core))` → `window.__companionRegisterCore?.(core)`（退回裸 core） | `01d232e9…4cf56b93` → `0f14f61cc00a6134d011d3815604df810913c3b031026044dd434c347f3f4736` | `node --test tests/m4-frontend.test.mjs` | exit 1；17/13/4/0 | 13 静态适配器、14 hook 模式、16 ticker 协调、17 moodface F-4 钩子测试（static 下无 look 抑制） | `01d232e9…4cf56b93`，一致 |

恢复后复跑 `node --test tests/config-v4.test.mjs tests/m4-frontend.test.mjs`：32/32 pass；复跑完整必跑聚焦集合 81/81 pass。

## 5. rev-m4-4a F-1..F-4 关闭表

| 项 | 复核证据 | 判定 |
|---|---|---|
| F-1 blocker：client priority 默认 3 / `|| 3` / `motion(action,0,3)` | `client.js:2774`、`:2784` 默认 2、保留显式 0；`:2785` 经 `live2dInvokeMotion`；源码无旧两串、无 priority 上下文 `|| 3`；VM 实测 motion/action 缺省 2、显式 0 保留、显式 3 保留；变异 b 红；S-32 单测/VM 通过 | **关闭**（真浏览器/真实模型待验；残余见 I-5/I-6） |
| F-2 high：库拒绝可见性未接生产链 | `live2dInvokeMotion` + `live2dRecordMotionRejected`：Promise false→记录 `motion-rejected`、reject→reason 保留、同步 throw→返回 unknown 并记录；均写 `window.__lysmorMotionRejected`（上限 20）、`console.warn`、经 `markMsg`→`HER_CTL.notice` 提示；探针三条路径+notice+warn 通过。残余：同步非 Promise false 不记录；异步拒绝时同步返回值仍为 `'motion'`；初始 `m.motion('idle')`(`:2884`)未包装；与共享 `recordMotionResult` 是复刻非共享 | **关闭（可见性目标达成）**，残余见 I-6（若严格要求「写回 op 结果」则仅部分，建议低风险补齐） |
| F-3 medium：视频页裸 core、无 hook、ticker 双写 | 主视频 `live2d.js` 已用适配器；`internalModel.on` 可用→hook，不可用→旧 core static；hook 写入顺序/值通过；ticker hook 不写 MouthOpenY，look 层由钩子独占时也不写 EyeBall；真实库确有 EventEmitter+`beforeModelUpdate`；600ms 删除。但 `live2d2.js`（`widget2.html` 陪玩窗口）仍传裸 core，实测 static；S-33/S-34 未覆盖该页面；hook 程序化眨眼覆盖库 eyeBlink 仍在 | **部分关闭**（主视频页关闭；widget2 残余见 I-4） |
| F-4 medium：EXPR_OVERRIDES 空/未消费共享表、缺 moodface override 负控 | 表声明与 `EXPRESSION_PRESETS` 8 项 override 三字段逐项一致（探针比对）；moodface VM 对 `sad` 手动表情可 blend、对 happy none；但仍是手抄/复刻，未 import 或构建共享 `expression.js`；真实 `want` 为 `exp*`/空串，与情绪键不相交，实测 `exp08_worry` 不受 blend 抑制；S-33 错标 overrideEye 负控只在纯模块/测试手动情绪名路径，不覆盖真实 mood 路径；测试 `moodfaceSrc.includes('EXPRESSION_PRESETS')` 实际只命中注释 | **部分关闭 / 未关闭**（表对齐达成；共享构建与真实 override 路径未达成，见 I-1/I-2） |

### 专项验收结论

- **S-32**：**通过（单测/VM 范围）**。client 与 src 的 normalizeCommand 均不再默认 3，显式 0 保留；变异 b 能红。真实浏览器与真实模型未测。
- **S-17 UI 部分**：**通过（静态/VM 范围）**。`/talk/state` 形状与 `talkStateUnavailable` 匹配；未启用不误报；启用且 fallback/probe 失败/降级→两处通话条显示「通话线不可用」；真实页面未验证。
- **S-34 两个前端同情绪参数一致**：**未通过/未验证**。两前端仍各有一套表情/override 实现，共享模块未被生产消费，moodface override 键与真实表情名不匹配；无截图/参数 diff。结构上不满足 §5.10，需要共享构建+真实参数对比。
- **S-35 面板各页签无空壳/健康通话状态有真实数据**：**部分**。系统页健康卡片用真实 shape VM 渲染成功（四态/held/failedFaces/skippedChecks/warnings/失败提示/打点回落均有数据或如实空态）；其余页签与真实 DSH Web 页面未在本审查覆盖，不能签全量 S-35。
- **/sys/timings 形状与客户端解析**：**不一致（部分可接受但不满足「最近 5 条打点」字面与 S-37）**。服务端聚合 stages，无最近样本；客户端 fallback 显示前 5 个 stage 的 last，at「—」，不显示 p50/p95；`/voice/timings` 同 handler 同形状。需要服务端补 `recent`（环形最后 5 条，含 stage/ms/ts）或改面板为分阶段 p50/p95 并改标题，见 I-3。
- **/sys/health 未内联 held，客户端 /outbox 补齐**：**可接受，建议服务端内联**。`/outbox` 同守卫且返回完整 `protocol.held`；探针验证合并显示、inline 时不发 outbox、outbox 失败+warning 可解析 count/warn/reasons、无信息时显示「未取到」不伪造 0；代价是每 10s 双请求、非原子、/outbox 失败且非 warn 时丢 count。

## 6. 问题清单

| 编号 | 级别 | 问题与证据 | 建议 |
|---|---|---|---|
| I-1 | **high** | moodface override 表真实路径不生效：`moodface.js:53-61` 键为 neutral/calm/happy/sad/low/sleepy/tired/excited，而 `tick()`（`:304-320`）的 want 来自 `/api/mood` 的 `expression`，后端实际为 `exp*`（`lifeviz/server.py`），`VIVID_POOLS`（`:39-45`）也是 exp*；`resolveOverride(name)` 查不到→全 none。VM 实测 sad→0.2 vs exp08_worry→0.4。`m4-frontend.test.mjs:390-412` 手动 `__companionSetExpression('sad')` 掩盖问题，`:394` 的 `EXPRESSION_PRESETS` 断言仅命中注释 `:52`。 | 统一键空间：在共享模块/构建期生成「exp* 表情名 → override/preset」映射，或让 moodface 的情绪路径使用共享 preset 名；给真实 `tick`/exp* 的 overrideEye/overrideLook 负控测试，删除仅注释命中的断言。 |
| I-2 | medium | F-4 共享构建未落地：`moodface.js` 手抄 FRAME_ORDER/EXPR_PARAMS/override 逻辑，`client.js:2595+` 另有自己的 LIVE2D_PRESETS/表达式钩子，`src/presence/expression.js` 在 `src/` 无任何生产引用；两个前端同情绪仍不能保证参数一致（S-34）。 | 把 expression.js（及 FRAME_ORDER/override）作为共享构建来源注入 moodface/client，或构建脚本生成表并加漂移校验；补双前端同情绪参数对比测试/记录。 |
| I-3 | medium | `/sys/timings` 与面板「最近 5 条打点」不一致：服务端 `index.js:4227-4237`+`metrics.js:56-80` 只回聚合 stages，无 recent 样本；客户端 `extractTimings` stages 分支（`client.js:158-164`）取前 5 stage 的 last、at=''，表格 at「—」，无 p50/p95（S-37 面板可读 p50/p95 未满足）；标题宣称「最近 5 条」误导；`/voice/timings` 回落与 `/sys/timings` 同 handler 同数据，真正的 `recent/items` 解析分支是死路径。 | 服务端 metrics snapshot/路由增加 `recent`（环形最后 5 条 `{stage,ms,ts}`，只读无文本），或客户端改为展示各阶段 p50/p95 并改标题；更新单测/VM 渲染断言。 |
| I-4 | medium | F-3 残余：`live2d2.js:55-56` 仍 `__companionRegisterCore?.(core)`，`widget2.html`（陪玩窗口，`app.js:1806` 确认）加载 moodface 后实测 mode=static；S-33/S-34 未覆盖 widget2，该页面无 hook 顺序/override 行为。 | 抽共享适配器（与 live2d.js 同一函数或构建产物），`live2d2.js` 注册 `__lysmorCompanionCoreAdapter(model, core)`；VM 增加 widget2 用例；确认 widget2 ticker 无 mouth 双写。 |
| I-5 | low | client priority 归一与共享实现漂移：`client.js:2774/2784` 用 `Number.isFinite(Number(...))`，null/''/false→0、true→1、-1/9/1.5 原样传库；共享 `normalizePriority` 对这些夹紧/截断、null 缺省 2。入队路径已被 `src/live2d.js` 归一，但直接 `live2dDispatch`/测试/未来调用会不同。 | 在 client 内联与 `normalizePriority` 等价逻辑（clamp 0..3、trunc、null/undefined/非有限→2；保留 0），或用构建共享。 |
| I-6 | low | F-2 残余：`live2dInvokeMotion` 只处理 thenable，同步返回非 Promise `false` 不记录（探针 recorded=false）；异步拒绝的同步返回值仍 `'motion'`；`client.js:2884` 初始 `m.motion('idle')` 未走包装；`__lysmorMotionRejected` 仅是全局数组/console，不进入 `/sys` 或服务端日志。 | 补 `if (ret === false) record...`；将初始 idle 动作也走 `live2dInvokeMotion`；如需跨端可见可暴露到健康/诊断；至少保留 console+notice。 |
| I-7 | low | 健康卡片测试假绿/小 UX：`data-health-status` 作为 prop 传给 `Pill`，但 `Pill`（`client.js:378`）只接收 tone/dot/children，VM 渲染树 0 节点带该属性；静态测试只查源码字符串。首次加载 `loading=true` 时也渲染「健康状态不可用/不可用」badge，没有「加载中」。 | 让 Pill 透传 data-* 或属性放外层 div；增加 VM 渲染断言（四态/失败/held/timings）；loading 时显示「检查中…」避免瞬时假红。 |
| I-8 | low | held 依赖二次 `/outbox` 请求：非原子、每 10s 双请求；`/outbox` 失败且 held.warn=false 且 count>0 时只能「未取到」；当前 warnings 只覆盖 warn 情形。 | 服务端 `/sys/health` 内联 `protocol.held`（+compatible/reason），客户端优先用内联，保留 warnings 兜底；可减少请求与竞态。 |
| I-9 | low | moodface hook 每帧强制写 `ParamEyeLOpen/ROpen`（4.6s 程序化眨眼），真实库在 emit 前已执行自带 eyeBlink，钩子会覆盖；F-5 未处理。 | 真实模型 10s 采样验证眨眼/表情冲突；考虑合并库 eyeBlink 输出或允许 overrideEye/保留库参数，不做无条件覆盖。 |
| I-10 | low/流程 | `lib/` 未重建：检查 `lib/config.js`（36390 字节，21:02）无 `schemaVersion`/`migrateConfig`，`lib/client.js`（254602 字节，21:26）无 `sysHealth`/`__lysmorMotionRejected`/`__lysmorCompanionCoreAdapter`，与 src 最新（22:34/22:36）不一致；当前运行部署仍是旧代码。 | lead 统一 `node build.mjs` 重建并刷新页面后，再跑真实配置首迁+浏览器验收；重建前不要声称线上已具备 v4/健康面板。 |
| I-11 | low | SystemView 位于「系统」页（配置表单所在，作为设置页合理），但不在 §5.10-4 所说概览三卡片位置，发现性弱；PANES 注释写「8 模块」实际 9 项；`tests/index.js` 头注释覆盖率数字（270 例）已过期（当前 717）。 | 确认产品口径：若概览需健康徽章则在 NowView 加摘要或把健康卡锚点显示在概览；更新过期注释。 |
| I-12 | low | 配置迁移无锁：`loadConfig` 迁移备份+写回未用 `saveConfig` 的 lock；并发 load（多进程/重载瞬间）可能同时备份/rename 竞写；首次真实迁移会覆盖已有 1472 字节 `config.json.bak`。 | 首迁一次前用 lock 或原子 temp；首次迁移前可保留旧 bak（如 `.bak.pre-v4`）；部署前告警/备份真实配置。真实用户配置当前未迁移，见 3.1。 |

## 7. 未覆盖与建议

1. **真实浏览器 / 真实 DSH Web 页面未验证**：所有 client 证据来自静态扫描、node:vm 抽取函数、以及迷你 React hooks 对 SystemView 的真实源码渲染（假 fetch）；未打开 DSH Web URL 验收真实布局、CSS 变量、10s 轮询、Popover 通话条、文件构建后的客户端 bundle。建议重建 lib 后在真实 DSH 页面走一遍：四态徽章（含断网/端口占用/慢响应）、held/failedFaces/skippedChecks/warnings、最近打点表、sys/timings→voice/timings 回落、talk 未启用/降级/失败提示。
2. **真实 Live2D 模型/浏览器未验证**：未加载 `companion_full/model3.json` 或播放 10s 采样；适配器形状已对照仓库内 minified pixi-live2d-display 的 `emit("beforeModelUpdate")`，但仍需真实模型验证 hook 写入顺序、眨眼 vs 库 eyeBlink、S-34 两前端同情绪参数 diff/截图。S-33 错标 overrideEye 负控目前只覆盖纯模块与手动情绪名，应在真实/真实形状的 exp* 路径补。
3. **widget2 陪玩窗口**：`live2d2.js` 未适配，建议与 I-4 一起修；否则 S-33/S-34 对完整视频面不闭环。
4. **moodface 共享构建**：F-4 仅表对齐，建议优先解决 I-1/I-2（键空间+共享生成），否则 override 是「声明正确但真实不用」。
5. **配置真实首迁**：真实 `~/.dsh/lysmor-companion/config.json` 目前仍是旧版（1516 字节，无 schemaVersion），本次只读未动；首次加载新代码会迁移并覆盖已有 `.bak`。建议部署前另存一份当前配置；迁移后用只读校验确认旧字段（尤其 voice provider/model/apiKey 等）逐项保留、schemaVersion=4、bak 等于迁移前文件。 `lib/` 重建由 lead 统一执行。
6. **测试改进**：减少纯源码字符串断言（`data-health-status`、注释中的 `EXPRESSION_PRESETS` 已证明会假绿），改为既跑 VM 行为/实际渲染又保留必要静态断言；补同步 false 拒绝、真实 exp* override、actual timings shape 的集成断言；更新 `tests/index.js` 注释计数。

## 8. 复现命令与证据位置

- 必跑测试：在 `dsh-plugin/lysmor-companion` 下运行第 1 节三条命令。
- 独立探针：
  - `node .tmp-m4-5-review/probe-config.mjs` → `.tmp-m4-5-review/config-probe.json`（149 断言）
  - `node .tmp-m4-5-review/probe-client.mjs` → `.tmp-m4-5-review/client-probe.json`（37 断言 + 4 观察项）
  - `node .tmp-m4-5-review/probe-live2d.mjs` → `.tmp-m4-5-review/live2d-moodface-probe.json`（25 断言）
  - `node .tmp-m4-5-review/probe-shapes.mjs` → `.tmp-m4-5-review/shape-probe.json`（服务端真实 shape）
- 变异：`node .tmp-m4-5-review/mutations.mjs` → `.tmp-m4-5-review/mutations.json`（三组均红，恢复 SHA 全一致）。
- 全量基线日志：`.tmp-m4-5-review/full-test.log`（717/716/0/1）。
- 审查结束：未提交 git；除本报告与 `.tmp-m4-5-review/` 外未留下改动；所有临时变异已按字节恢复。
