# M4-4a 审查报告：presence 纯模块 + live2d priority + 视频页 moodface 钩子
> **文档状态：review（审查/验收记录，非规范）** · 主题归口与最终状态见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)

- 审查时间：2026-12-17 22:25–22:30（Asia/Shanghai）
- 审查者：rev-m4-4a
- 审查对象：`dsh-plugin/lysmor-companion/src/presence/motion.js`、`src/presence/expression.js`、`src/presence/lipsync.js`、`src/live2d.js`、`code/video/static/live2d/moodface.js`、`tests/presence.test.mjs`、`tests/index.js`（未提交工作树）
- 设计依据：`docs/research/2026-12-17-system-refactor.md` §5.9（1005–1021）、§8 S-32/S-33（1241–1242）、§8.3 负控（1265）
- 约束遵守：未修改 `src/`、`tests/`、`docs/` 中除本报告外的任何文件；未修改 `src/client.js`、`src/config.js`、`code/video/static/live2d/live2d.js`、`src/index.js`；未提交 git。变异试验均在 `finally` 中恢复原字节并复核 SHA256。独立探针与原始输出放在 `.tmp-m4-4a-review/`。

## 结论：needs_revision

新模块本身的纯逻辑、单测、变异负控均通过；600ms 周期清写确已删除，钩子/静态回退在 VM 假 core 下成立。但 **S-32 在真实执行链路上尚未闭环**：`src/client.js` 仍把 `motion` 优先级写死为 `Number(item.priority) || 3`、把语义 `action` 写死为 `model.motion(action, 0, 3)`，并且 `recordMotionResult` 在 `src/` 中没有任何生产调用点，库拒绝/拒绝原因不会写回 op 结果与日志。因此当前快照不能签 PASS；若 M4-5 确认在接线 PR 中关闭下列 F-1/F-2 及 F-3/F-4 的集成项，可复核后转 pass。

## 1. 必跑测试结果

工作目录：`D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion`，Node v22.23.4。

| 命令 | tests | pass | fail | skip | 备注 |
|---|---:|---:|---:|---:|---|
| `node --test tests/presence.test.mjs` | 29 | 29 | 0 | 0 | 29 例全绿；变异恢复后复跑仍 29/29 |
| `node --test tests/live2d.test.mjs tests/live2d-assets.test.mjs tests/live2d-runtime.test.mjs` | 9 | 9 | 0 | 0 | 分别 7 + 1 + 1 例，均绿 |
| `node --test tests/` | 649 | 648 | 0 | 1 | 约 49.2s；`tests/index.js:79` 已登记 `presence.test.mjs`，全量包含本次 29 例 |

## 2. 基线 SHA256（审查与变异恢复校验）

| 文件 | SHA256 |
|---|---|
| `dsh-plugin/lysmor-companion/src/presence/motion.js` | `66ade34203ed2db36f0e393a6c42f87707045950fdd791e12ec918bbd0e617a8` |
| `dsh-plugin/lysmor-companion/src/presence/expression.js` | `a6a4899398ce0ebbd85cddb1cf2f65fa2ad25b2b7654f1c7c58b54e2f60b3d9b` |
| `dsh-plugin/lysmor-companion/src/presence/lipsync.js` | `8262c1dbba6ea67b39978aaf72f6385d8245c45037ea7f47054f1bc016c5a8e5` |
| `dsh-plugin/lysmor-companion/src/live2d.js` | `5bf3d63ff8983ef175da652eb7dd173c05b52f4abf8bb69ee133437fb57322db` |
| `code/video/static/live2d/moodface.js` | `5f726912e8084281b016bb9201b5d995619a9233e0d5b3b74d09320e1383c4fc` |
| `dsh-plugin/lysmor-companion/tests/presence.test.mjs` | `4d1d615cb4956103163dd7e43a7f1f18846b4021e449ce4f11906d0e06082db1` |
| `dsh-plugin/lysmor-companion/tests/index.js` | `ca5f92b6f70f9fd8f4d3389da741cdf48c56e592993b6e30c1e499a57a5160d3` |

变异后所有目标文件 SHA256 与上表逐字节一致（`restoredIdentical: true`）。

## 3. 独立探针结果

脚本：`.tmp-m4-4a-review/probe.mjs`（真实 `import` 模块；moodface 用 `node:vm` 假 DOM/假 core/假定时器），原始 JSON：`.tmp-m4-4a-review/probe.json`。

### 3.1 motion

- `PRIORITY = {IDLE:1,NORMAL:2,FORCE:3}`、`PRIORITY_NAME` 映射固定且冻结。
- `normalizePriority` 实测：

| 输入 | undefined | null | NaN | 0 | 1 | 2 | 3 | -1 | 9 | '2' | true |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 输出 | 2 | 2 | 2 | 0 | 1 | 2 | 3 | 0 | 3 | 2 | 2 |

- `toMotionCall`：`{group:' happy ',index:1,priority:0}` → `{group:'happy',index:1,priority:0}`；`null` → `{group:'idle',index:0,priority:2}`；`{group:'',index:-5,priority:'2'}` → `{group:'idle',index:0,priority:2}`。
- 真 import `src/live2d.js` 的 `normalizeCommand({op:'motion',group:'idle'})`：缺省 → `ok:true, item.priority:2` 且 `'priority' in item === true`；`priority:0` → `0`；1/2/3 → 原值；-1 → 0；9 → 3；`'2'`/true → 2。
- `recordMotionResult`：同步 `false`、`Promise.resolve(false)`、`Promise.reject(new Error('lib reject'))`、函数同步 throw、传入 `Error` 值、函数返回 rejected Promise 均返回 `{ok:false,rejected:true,reason}`；同步/异步 throw 与 reject 的 reason 保留原文；调用方传 `{log}` 时每次拒绝都写入日志（实测 6 次拒绝产生 6 条日志，成功不写），传 `{logger}` 调 `warn` 1 次；`op`/`meta` 合并入日志条目。
- **接线事实**：`src/` 中只有 `src/live2d.js` 引用 `normalizePriority`，`recordMotionResult` 仅被测试引用，没有生产调用点；`src/client.js:2585` 仍为 `Number(item.priority) || 3`，`src/client.js:2593` 仍为 `model.motion(action, 0, 3)`（行号为 22:29 快照）。

### 3.2 expression

- `FRAME_ORDER = ['mouth','expression','blink','look']`，冻结。
- 合成顺序：同一参数 `ParamSame` 在四层分别为 1/2/3/4 时输出 4；数组 layers 与对象 layers 等价，实测 `ParamOrderProbe` 输出 look 值 4。
- override 行为（`layers.mouth={ParamMouthOpenY:.8,ParamMouthForm:.4}` 等）：

| 目标层 / 模式 | none | block | blend 默认 amount=.5 | blend amount=.25/.3 |
|---|---|---|---|---|
| mouth `ParamMouthOpenY` / `ParamMouthForm` | .8 / .4 | 0 / 0 | .4 / .2 | .6000000000000001 / .30000000000000004 |
| blink `ParamEyeLOpen` / `ParamEyeROpen` | .75 / .75 | 0 / 0 | .375 / .375 | amount .3 → .525 / .525 |
| look `ParamEyeBallX` | .8 | 0 | .4 | .6000000000000001 |

- 多层 `1 - Σamount`：preset `overrideLook:'blend', amount:.5` + expression 层 `overrideLook:'blend', amount:.25`，`ParamEyeBallX:.8` → `.2`（缩放 .25）；再加 block 与 blend 叠加 → `0`（下限夹紧）。
- 入参不变：冻结 layers/preset 后调用不抛错，序列化前后完全一致，返回新对象；两次调用输出深相等但对象不同。
- 所有 8 个 preset 的 `overrideMouth/Eye/Look` 字段均为合法值，`overrideEye` 全为 `none`；happy 参数仅 `PARAM_EXP4:1, PARAM_EXP5:-1`。
- S-33 负控在纯模块层真实有效：见第 4 节直接错标 `happy.overrideEye='block'`，眨眼参数从 .75 变 0，断言「未被抑制」失败。

### 3.3 lipsync

- `opennessAt` 边界：`elapsedMs <= 0`、`elapsedMs >= durationMs`、`durationMs <= 0`、elapsed/duration 为 NaN 均返回 0；`{elapsedMs:300,durationMs:1000,level:.8}` 返回 .8。
- 确定性：同输入 `level` 结果 .6，文本兜底两次结果均 `0.7724337270763605`，`envelope:[[0,0],[1,1]]` 在 500ms → .4，`[0,1,0]` → .8，`gain:2, level:.8` 夹紧为 1。
- `createLipsync`：200ms → .9；回拨到 100ms → 0（旧样本不重新张嘴）；再走 300ms → .5；`reset()` 后 100ms → .5。非单调旧时间不推进 `lastElapsed`。
- 源码无 `new Audio` / `document.` / `.play(` 引用；纯函数只吃 `elapsedMs/durationMs/level/envelope/text/gain`。**未接 `audio/playback.js` 或播放器**，由 M4-5 接线（遗留）。

### 3.4 moodface（VM 假 DOM / 假 core）

- **注册形状 A**：`core.beforeModelUpdate(fn)` → `__companionMoodfaceMode === 'hook'`，`core.hook` 为函数。设置 `__companionLevel=.4`、`__companionSetExpression('exp04_blush')`、`__companionLookParams` 后调用 hook，写入序号：`ParamMouthOpenY`=0、`PARAM_EXP4=1`=8、`ParamEyeLOpen`=9、`ParamEyeBallX`=11，顺序满足 `mouth < expression < blink < look`；口型值 `0.88`（.4×2.2），look 值 .4。
- **注册形状 B**：`core.on('beforeModelUpdate', fn)` → mode=`hook`，事件名为 `beforeModelUpdate`，触发一次写入 `PARAM_EXP5=1`、`ParamMouthOpenY`、`ParamEyeLOpen/ROpen`。
- **旧 core 无钩子**（仅 `setParameterValueById`）→ mode=`static`；注册时只写 7 个 `PARAM_EXP2..8` 清零（全为表情参数，无 mouth/eye/look）；`intervalsDelta=0`、`timersDelta=0`；之后 `__companionSetExpression('exp04_blush')` 只写一次 8 个表情参数（7 清零 + `PARAM_EXP4=1`），不再新增定时器，不清写口型/眼/视线。加载时唯一 interval 为 `tick` 的 `[2000]`（port 8003，`POLL_MS=2000`），无 600ms。
- **源码扫描**：`setInterval(paint, 600)` / `setInterval(() => paint(want), 600)` 均不存在；全部 `setInterval` 调用只有 `setInterval(tick, POLL_MS)`。
- **对外语义**：`__companionSetExpression('exp04_blush')` 后 `__companionExpression()` 返回 `exp04_blush`；`__companionFlashExpression('exp05_oo',50)` 期间返回 `exp05_oo`、写入 `PARAM_EXP5=1`，定时回调后恢复 `exp04_blush`；`__companionShowExpression('exp08_omouth',100)` 设置 lock=true 且 want 正确，回调后 lock=false。`__companionRegisterCore` 正常注册 core 并刷新当前 `want`。
- **真实视频页形状**：`code/video/static/live2d/live2d.js:364` 取 `model.internalModel?.coreModel`，`:393` 调用 `window.__companionRegisterCore?.(core)`；该 core 是原始 Cubism CoreModel，页面没有 `beforeModelUpdate` 注册适配器。用只有 `setParameterValueById/getParameterValueById/getParameterIndex/getParameterCount` 的假原始 core 实测 → mode=`static`，`intervalsDelta=0`、`timersDelta=0`。`live2d2.js:55–56` 同样直接传 `coreModel`。此外 `live2d.js:460` 的页面 ticker 每帧仍直接写 `ParamMouthOpenY`，`:451–452` 每帧写 `ParamEyeBallX/Y`。
- **真实页评估**：当前真实页走 static 回退，符合设计「钩子不可用 → 静态表情（不周期清写、不回退 600ms）」的降级要求，且删除了 600ms 周期回零；但真实页尚未进入 hook 模式，override/顺序/眨眼逻辑只在 VM 假 core 下验证过。M4-5 接适配器时还需处理页面 ticker 与 moodface 双写 `ParamMouthOpenY`、`ParamEyeBallX/Y` 的冲突，否则不能算「单一表达式写入点」。

## 4. 变异负控与 S-33 负控（真做、真恢复）

脚本：`.tmp-m4-4a-review/mutations.mjs`、`.tmp-m4-4a-review/s33-negative.mjs`，原始输出：`mutations.json`、`s33-negative.json`。

| 负控 | 变异 | 原始 SHA | 变异 SHA | 运行结果 | 恢复 SHA / 一致 |
|---|---|---|---|---|---|
| a | `motion.js::normalizePriority` 退回默认 3 / `|| 3`（非有限数返回 3；有限值 `Math.max(0,Math.min(3,trunc(v))) || 3`） | `66ade342…e617a8` | `f51453f8…e5f5d24` | `presence.test.mjs` exit 1，`# tests 29 / pass 25 / fail 4`；红：2 缺省/非数字（expected 2 actual 3）、3 保留 0（expected 0 actual 3）、4 toMotionCall、5 normalizeCommand | `66ade342…e617a8`，一致 |
| b | `expression.js::applyExpressionHook` 把 `scale = field ? suppressionScale(...) : 1` 改为 `scale = 1`（block 失效） | `a6a48993…60b3d9b` | `0098944a…c2c188` | `presence.test.mjs` exit 1，`# tests 29 / pass 25 / fail 4`；红：14 overrideMouth（expected 0 actual .8）、15 overrideLook、16 S-33（expected 0 actual .75）、17 纯函数 | `a6a48993…60b3d9b`，一致 |
| S-33 直接错标 | `expression.js` 中 `happy` preset 改为 `definePreset(..., { overrideEye: 'block' })` | `a6a48993…60b3d9b` | `5d8cdbaf…e3ece47` | 基线 probe exit 0（overrideEye=none，eyes=.75）；变异后 probe exit 1，`AssertionError: 错标 overrideEye=block 时眨眼不得被抑制 0 !== 0.75`，输出 eyes=0；presence tests 同时 25 pass / 4 fail | `a6a48993…60b3d9b`，一致 |

补充：RESTORE 后复跑 `node --test dsh-plugin/lysmor-companion/tests/presence.test.mjs` 为 29 pass / 0 fail。

## 5. 设计对照表（§5.9 第 1–4 条 + 回退）

| 设计条 | 要求 | 实现证据 | 判定 |
|---|---|---|---|
| §5.9-1 priority 映射 | 1→IDLE、2→NORMAL、3→FORCE，默认 NORMAL，0 保留，不再 `||3` | `PRIORITY`/`PRIORITY_NAME` 冻结；`normalizePriority` 与真实 `normalizeCommand` 实测缺省 2、0 保留；`live2d.js` 已去掉旧夹紧默认 3 | 纯模块/命令归一通过；**执行链路部分失败**：`client.js:2585` 仍 `\|\| 3`，`:2593` action 仍 `3`，`priority:0` 到执行端变 3，`op=action` 仍强制打断 NORMAL |
| §5.9-1 库拒绝可见 | 库拒绝时 `rejected` 写回 op 结果与日志 | `recordMotionResult` 对 false/Promise false/reject/throw/Error 返回 `{ok:false,rejected:true}` 并写日志；探针覆盖全部路径 | 纯函数通过；**未接线**，`src/client.js` 忽略 `model.motion` 返回值、catch 只返回 `'unknown'`，无 `rejected`/日志，故设计意图未达成 |
| §5.9-2 单一表达式写入点 | 两前端通过 `beforeModelUpdate` 按口型→表情→眨眼→look；删除 600ms 周期 | `expression.js` 定义并验证 `FRAME_ORDER`；moodface VM hook 两形状均按此顺序写入；源码与 VM 均确认无 600ms 周期清写，仅 `tick` 轮询 | 纯模块+VM 通过；真实页当前 static 回退（钩子未接），moodface 自有一份重复逻辑且与页面 ticker 双写 mouth/gaze；需 M4-5 适配器与收敛后才是真正单一写入点 |
| §5.9-3 override 策略 | 每个 preset 声明三字段，none/block/blend，`1-Σamount` 乘法抑制 | preset 全含三字段；none/block/blend 三通道探针数值正确；多层 Σamount 得出 .2 / 0；不改入参；S-33 错标红 | 纯模块通过；moodface `EXPR_OVERRIDES` 为空、未消费 preset 表，override 在真实 moodface 尚未启用（见 F-4） |
| §5.9-4 口型与播放同源 | 由 `audio/playback.js` 播放时钟驱动，不再第二个 `<audio>` | `lipsync.js` 纯函数吃 elapsed/duration/level/envelope，支持单调时钟、回拨归零、reset；无 Audio 引用；`__companionMouthOpen` 可作为 moodface 钩子输入 | 纯模块通过；**未接播放器**，`src/client.js`/playback 未调用 `createLipsync/opennessAt`，同源目标端到端未验证（M4-5 依赖） |
| §5.9-5 模型资产 | `companion_full/model3.json` 外部依赖，验收部署机跑，CI 只静态断言 | 本次仅在 Node/VM/源码层验证，未加载真实 `model3.json` 或浏览器渲染 | CI 静态与纯逻辑通过；真实模型/浏览器验收未执行（环境外部依赖） |
| 失败回退 | 钩子不可用 → 只用 idle + 静态表情；模型缺失 → 占位提示 | moodface 旧 core 实测 mode=static，只写一次表情、不新增 interval/timer、不周期清写；`live2d.js` 真实页当前即走该路径 | 回退语义符合设计；真实视频页因未接适配器暂处于此回退状态 |

## 6. 问题清单

| 编号 | 级别 | 问题与证据 | 建议处置 |
|---|---|---|---|
| F-1 | **blocker（S-32 端到端；跨卡 M4-5）** | `dsh-plugin/lysmor-companion/src/client.js:2585` `op==='motion'` 仍 `model.motion(..., Number(item.priority) || 3)`，`priority:0` 被 `||3` 变 3；`:2593` 的语义 action 仍 `model.motion(action, 0, 3)`，不传 priority 的动作仍 FORCE 3，可能打断正在播的 NORMAL。`live2d.js` 的 `normalizeCommand` 修复只在入队前，不能覆盖执行端。`src/index.js:3056`（快照）工具 schema 描述仍写「优先级 1..3，缺省 3」。 | M4-5 接线时改为：motion 用 `normalizePriority(item.priority)` 默认 2 保留 0；action 默认用配置/常量 2；更新工具 schema 描述为 0..3、缺省 2；补执行端行为测试（priority:0 与缺省均不把 3 传给库）。 |
| F-2 | **high（跨卡 M4-5）** | 库拒绝可见性未接生产链：`recordMotionResult` 全仓库无生产调用；`client.js:2585` 忽略 `model.motion(...)` 返回值，异常 `catch` 返回 `'unknown'`，无 `{ok:false,rejected:true,reason}` 回写也无日志。设计 §5.9-1「库拒绝时把 rejected 写回 op 结果与日志」未达成。 | M4-5 在 `live2dCommand` 用 `recordMotionResult` 包装 `model.motion`（并传入 logger、op/group/index 元数据），把结果纳入执行回执/日志；增加库 resolve false、reject、throw 的端到端/运行时回归。 |
| F-3 | medium（M4-5 依赖） | 真实视频页 `live2d.js:364/393` 传的是原始 `coreModel`，无 `beforeModelUpdate` 注册能力，VM 实测 mode=static；同时页面 ticker `:460` 每帧写 `ParamMouthOpenY`、`:451–452` 每帧写 `ParamEyeBallX/Y`，与 moodface 钩子写入存在双写/顺序竞争。`live2d2.js:55–56` 同形状。 | M4-5 适配器需为原始 core/model 提供 beforeModelUpdate 注册入口；把页面 ticker 的 mouth/gaze 写入纳入统一钩子或移除重复写，真实页跑通 hook 模式后再复核 S-33；在此之前 static 回退可接受。 |
| F-4 | medium | 共享模块未真正被两前端消费：`code/video/static/live2d/moodface.js:51` `EXPR_OVERRIDES = Object.create(null)` 永远为空，`resolveOverride` 对任何表情都返回 none；moodface 复刻了一份 FRAME_ORDER/EXPR_PARAMS/override 逻辑，不 import `src/presence/expression.js`，preset 表选择逻辑未消费；S-33 负控只验证了纯模块，不验证 moodface 真实 override。 | 把 `presence/expression.js` 作为构建/共享来源（构建期生成或直接引入），给 moodface 的表情名补 preset/override 表并让 EXPR_OVERRIDES 来自共享表；补 moodface 层的 overrideEye 负控，避免两份逻辑漂移。 |
| F-5 | low | moodface hook 模式 `writeBlink` 每帧强制写 `ParamEyeLOpen/ROpen`（4.6s 确定性周期），可能与 Live2D 库自带 eyeBlink/模型表情对眼睛的驱动互相覆盖；`writeLook` 只读 `__companionLookParams`，未与 gaze 仲裁统一。 | 在真实模型/浏览器验证；优先接入库的 eyeBlink 系数或与库参数合并，避免直接覆盖；明确视线唯一仲裁者。 |
| F-6 | low | 测试中命令组合的 `node --test tests/live2d.test.mjs tests/live2d-assets.test.mjs tests/live2d-runtime.test.mjs` 只输出 9 例（7+1+1），不是失败；已逐个确认三文件均被加载。 | 无需修改，记录口径避免误以为只跑了第一文件。 |

## 7. 未覆盖与建议

1. **真实浏览器/真实模型未验证**：没有启动视频页加载 `companion_full/model3.json`，未做 10s 真实采样、S-34 双前端参数一致性对比或截图；本次 600ms 删除证据为源码 grep + VM 假定时器/假 core 注入。建议 M4-5 部署机验收：录 10s 旧 core 与新适配器 core 的写入轨迹，确认无周期回零、hook 顺序和单写者。
2. **口型播放同源未验**：`lipsync.js` 未接 `audio/playback.js`/播放器；建议接线后用同一播放时钟同时驱动 `<audio>`/WebAudio 与 `createLipsync`，测试时间回拨、重置、句末归零。
3. **库拒绝路径仅纯函数验证**：未用真实 `pixi-live2d-display` 的 `model.motion()` 返回 false/reject 做端到端验证；建议 M4-5 用假 model + 真 `live2dCommand` 或运行时测试覆盖日志与回执。
4. **遗留已知项**：preset 未被 moodface 选择逻辑消费（EXPR_OVERRIDES 为空）；hook 模式程序化眨眼可能覆盖库 eyeBlink；真实模型资产外部依赖；真实视频页未接适配器时走 static；M4-5 接线时需一并处理 F-1～F-4，再复核本报告结论。

## 8. 复现命令与证据位置

- 单元测试：`cd dsh-plugin/lysmor-companion && node --test tests/presence.test.mjs`；`node --test tests/live2d.test.mjs tests/live2d-assets.test.mjs tests/live2d-runtime.test.mjs`；`node --test tests/`。
- 独立探针：`node .tmp-m4-4a-review/probe.mjs`（结果 `.tmp-m4-4a-review/probe.json`）。
- 变异负控：`node .tmp-m4-4a-review/mutations.mjs`、`node .tmp-m4-4a-review/s33-negative.mjs`（结果同目录 `mutations.json`、`s33-negative.json`）。
- 审查结束时未提交任何变更；除本报告外没有改动仓库受追踪源码/测试文档。