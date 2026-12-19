# M7 Stage 1 返工复核报告（Barge 说话人门，2026-12-18）
> **文档状态：review（审查/验收记录，非规范）** · 主题归口与最终状态见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)

> 审查对象：仓库 `D:/DSH-PLUGIN/Lysmor` 当前未提交工作树（基线 `8449ebc` 的返工后版本）。审查角色：独立审查者 `m7-rev-barge`（非实现者）。
> 复核范围：上一轮报告 `docs/review/2026-12-18-m7-stage1-review.md` 的 H1/H2/M1/M2/M3/L1–L4；只读源码/测试，未修改 src/tests/其它 docs，未提交 git。审查产物在 `dsh-plugin/lysmor-companion/.out/rev-m7-1/`（未入 git）。
> 复核时 `src/client.js` SHA256：`F375544BC11CC36BB0D69CE56F68B3F144B0290D505429AD6F589A527A6AE1EA`（负控后已核对一致）。
> **最终状态更新：第 8 节二次复核结论为 pass，`src/client.js` SHA256 `C4C8C69031309DBEE6537E9FB4EEE270E713A2EF949F5D3BB1A1FFC3079A299D`；§1–§7 为首轮 needs_revision 记录，保留作历史。**

## 1. 结论

**结论：needs_revision**。

- **H1 已关闭**：`/config` 异步拉取与 `gateConfigPending` 已删除；`/voice/status` 在创建引擎前同步确定配置，不再出现“播放中晚到配置激活门控”。独立探针覆盖 pending→other、pending→静音、晚返回、close、status pending/reject，other 取消在 base suspend 帧调用 `onBargeResume` 一次，`SPEECH.ducking` 恢复，未再出现静音卡死。
- **H2 未完全关闭（High，阻塞）**：正常返回的 `/voice/status` 携带 `bargeGate.enabled=false` 时已正确不探测；但 `/voice/status` 请求失败、返回非 JSON、403 或 `{ok:false}` 时，`startVad` 的 `.catch(() => null)` 使 `st` 为空，`bgCfg.enabled !== false` 把门控默认成 **true**。若服务端实际配置为 `addressee.bargeGate.enabled=false` 且该请求失败，客户端仍会调用 provider 探测。此即上一轮 H2“配置读取失败忽略 disabled”的残留路径。
- **M1 已关闭**：引擎内无 `fetchJson` / `API.config`；`/voice/status` 仅新增数值 `probeTimeoutMs` / `rejectThreshold` 与布尔 `bargeGate.enabled`，经同一 `guardRoute`，未新增密钥/服务地址字段。
- **M2 已关闭**：`resolveGate('other')` 无已暂存 base 事件时只置 `gate='other'`，等 base suspend/commit 到达才 `cancelOther`；独立探针确认 resume 在 3560ms（base suspend 帧），不是 3240ms。
- **M3 部分关闭（Medium）**：`barge-gate.test.mjs` 9→14 例，补齐 pending→other、pending→静音、close 后 deferred、suppress 期间 ASR、provider 晚注入、显式 disabled、仅 `score`→unknown 等；但生产 `startVad` 配置注入仍只有源码字符串断言（test m 未执行 `startVad`），没有 `/voice/status` 失败/pending 的动态回归，且 test m 反向钉住了不安全的 `bgCfg.enabled !== false` 回退。
- **L1–L4 已关闭**（L1 仍有同值本地常量，但完整 deepEqual 已恢复，见 §3）。

## 2. 逐项关闭情况

| 项 | 结论 | 证据（当前工作树） |
| --- | --- | --- |
| H1 | ✅ 关闭 | 引擎不再含 `fetchJson` / `API.config` / `gateConfigPending`（`client.js:705-921`、`barge-gate.test.mjs:188-190`）；`startVad` 在 `fetchJson(API.voiceStatus)` 之后才 getUserMedia/创建引擎（`client.js:4334-4436`）。独立探针 64/64：pending→other 仅 `resume` 1 次（不转发暂存 suspend）、state=idle、timer=0；pending→静音 `resume` 1 次、timer 清、晚解析忽略；`onBargeResume` 后模型 `ducking=false`、无 suspend/commit。对照实际 `SPEECH.resume`（`client.js:3289-3293`）会清 `ducking` 并恢复 AudioContext。 |
| H2 | ❌ 未完全关闭（High） | 成功响应路径：`/voice/status` → `bargeGateEnabled=false` → `createWorkletVadEngine` opts → `maybeStartGateProbe` 提前 return，探针 0 次、旧 suspend/commit 1 次（独立 startVad 探针 n1 + 真实引擎）；provider 晚注入仍不探测（探针 e、仓库测试 c/e/k）。失败路径：`client.js:4334` catch→`null`，`:4337` `bgCfg={}`，`:4340` `enabled !== false`→true，`:4347-4350` 注入 enabled=true；独立 startVad 探针 n4 记录 `engineCalls=1`、`addressee.bargeGate.enabled=true`，真实引擎 `probeCalls=1`。 |
| M1 | ✅ 关闭 | `git diff`：引擎内无 fetch；`index.js:4324-4332` 只下发 `speaker:{probeTimeoutMs,rejectThreshold}` 与 `bargeGate:{enabled}`，仍经 `guardRoute`（`index.js:3321-3342`）。独立探针确认每段无 `/config` 请求、无每帧/重复请求；`status` pending 期间不创建引擎（因此不存在中途门控窗口）。 |
| M2 | ✅ 关闭 | `client.js:839-864`、`:908-913`；探针 a：probe 于 3240ms 解析 other 时 resume=0，3560ms base suspend 帧 resume=1；pending→other：base suspend 已暂存时解析立即取消，resume=1、无 suspend/commit、state=idle；测试 a/g 已用时间点 3560 断言。 |
| M3 | ⚠️ 部分关闭（Medium） | 14 例行为测试均通过（见 §4）；新增覆盖 pending、close、suppress ASR、晚注入、disabled、副字段等。缺口：test m（`:611-629`）只做 `clientSrc.slice` 后 `includes` 字符串断言，不执行 `startVad`；没有 `/voice/status` pending/reject/`{ok:false}` 用例。负控 n3（把 `bgCfg.enabled !== false` 改为 `true`）仅 test m 红，1–13 行为测试全绿。 |
| L1 | ✅ 关闭 | `turn/addressee.js:7-21` 增加冻结 `bargeGate:{enabled:true}`，`cloneDefaults` 复制 `bargeGate`（`:30-43`）；`config.test.mjs:289` 恢复 `DEFAULTS.addressee` 与 `ADDRESSEE_DEFAULTS` 完整 `deepEqual`，新增缺省/脏值/布尔归一/引用隔离用例通过；独立探针核对 frozen 与 JSON 相等。备注：`config.js:193` 仍有本地 `ADDRESSEE_DEFAULT_BARGE_GATE` 与 `addressee.js` 同值双常量，非阻塞卫生项。 |
| L2 | ✅ 关闭 | `classifyGateResult` 只读 `ownerScore`（`client.js:813-823`）；仅 `{score:0.90}` 的测试 c6 与独立探针 c:`only-score` 均按 unknown 旧行为 suspend/commit，未调用二次兜底。 |
| L3 | ✅ 关闭 | `client.js:872-875` catch 后 `gate='unknown'` 且不调 provider；独立探针注入 `downsampleTo16k` 对 48k 抛错：`probeCalls=0`、旧 suspend/commit、无定时器。 |
| L4 | ✅ 关闭 | `close` 调 `resetGateSegment`（`client.js:1097-1100`），timer/回调清理探针 h 通过；`startLegacy` 已注明不门控（`:4363-4364`）；原 `gate==='other'` 分支现由 M2 的到达时序实际触达（`:913`），不再是死分支。 |

## 3. 当前阻塞问题（需修复后复审）

### H2-R｜High｜`/voice/status` 读取失败/错误响应时仍按 enabled=true 探测，违反关闭契约

- 位置：`dsh-plugin/lysmor-companion/src/client.js:4334-4350`（尤其 `4334` catch→null、`4340` `bgCfg.enabled !== false`、`4347-4350` 注入），`tests/barge-gate.test.mjs:617`（现有断言把该回退钉成期望行为）。
- 事实/证据：
  - 独立探针 `rereview-probe.mjs` n4（真实执行切出的 `startVad`，stub `fetchJson`/媒体/引擎接收器）：status promise reject 后 `state.engineCalls=1`，捕获 `opts.addressee={bargeGate:{enabled:true},speaker:{rejectThreshold:0.45,probeTimeoutMs:150}}`；将捕获项送入真实引擎并挂 provider，3s voiced 后 `probeCalls=1`（结果为 other，事件为 `[duck@3000,resume@3560]`）。
  - 同一失败也发生在 `fetchJson` 返回 `{ok:false,code:'FORBIDDEN'}` / HTTP 500 JSON / 非 JSON（因为 `st.addressee` 缺失）；此时即使用户配置 `addressee.bargeGate.enabled=false`，客户端也无法获知并按 true 探测。
  - H1 的卡死已不复发：该路径仍会在 base suspend 帧调用 resume（事件 duck/resume，无 suspend/commit）；但“enabled=false 不调用 provider”是硬契约，且上轮 H2 的必需回归（fetch reject/超时 + 服务端 disabled → probe 0 次）尚未满足。
- 必需修法：
  1. 在 `startVad` 区分“状态成功且带明确配置”与“失败/错误”。配置不可用时 fail-safe 关闭门控：例如 `var gateCfgOk = !!(st && st.addressee && st.addressee.bargeGate && typeof st.addressee.bargeGate.enabled === 'boolean'); var bargeGateEnabled = gateCfgOk && bgCfg.enabled === true`（或在 `.catch` 返回显式 error 标记后强制 false）。缺失/失败时保持旧 barge 路径且不调用 provider；只有成功拿到 `enabled===true` 才启用。
  2. 同步修正 `tests/barge-gate.test.mjs:617` 的静态断言，并增加动态回归：执行 `startVad`（VM stub 与独立探针同类）或抽出 `statusToAddresseeConfig(st)` 纯 helper 并接入 startVad，覆盖 status resolve `enabled=false` → 注入 false + probe 0；status reject / `{ok:false}` / 非 JSON → 注入 false + probe 0 + 旧 suspend/commit；status resolve `enabled=true` → 注入 true + probe 1；status pending 期间不创建引擎。
  3. 修复后至少复跑本报告探针 n1/n4/n5、定向与全量，再送复审；不要以现有静态断言替代行为测试。

### M3-R｜Medium｜`startVad`/`/voice/status` 生产路径缺动态测试，且 test m 静态断言反向固化不安全回退

- 位置：`tests/barge-gate.test.mjs:611-629`（test m 只 slice 后 `includes`）；独立探针显示真实执行行为与静态断言不同——成功 disabled 路径正确，但失败回退 enabled=true 未被仓库测试捕获。
- 负控证据：n3 把 `client.js:4340` 改为 `var bargeGateEnabled = true` 后，只有 test m（not ok 14）红，其余 13 个行为测试全绿；说明当前仓库行为测试不覆盖生产配置注入链。
- 建议：将 `/voice/status` 响应到 `opts.addressee` 的归一抽成纯 helper（startVad 调用），在 `barge-gate.test.mjs` 或 `addressee-wiring` 做表驱动动态断言；至少覆盖 status reject/错误形态与 enabled=false，并保留现有 engine 测试。

## 4. 本次验证证据

### 4.1 测试
- 定向（lead 指定文件集：`tests/barge-gate.test.mjs tests/barge.test.mjs tests/config.test.mjs tests/m5-wiring.test.mjs tests/playback-client.test.mjs tests/addressee-wiring.test.mjs tests/addressee.test.mjs tests/interjection-order.test.mjs tests/speech-wiring.test.mjs`）：`204 tests / 204 pass / 0 fail / 0 skipped`，约 `6.78s`（恢复后复跑同绿）。说明：实现者自述 219/219，本次按上述文件集实测 204；全量数字与实现者一致，差异仅在定向文件集选择，不影响结论。
- 全量 `node --test tests/`（工作目录 `dsh-plugin/lysmor-companion`）：`tests 924 / pass 923 / fail 0 / skipped 1 / cancelled 0`，`duration_ms 51324.6292`（约 51.32s），退出码 0。
- `barge-gate.test.mjs` 14 个用例：h、a–g、close、i、j、k、l、m 全部通过。`tests/addressee-wiring.test.mjs:652` 的真 HTTP `/voice/status` 用例通过（默认与自定义配置、API key 不回显、`token|serviceUrl` 不出现）。
- `git diff --check` 无输出。
- **lib 未重建（非失败项）**：`src/client.js` SHA256 `F375544B...6AE1EA`，`lib/client.js` SHA256 `030A85F5...4D335C8`（不同）；按 lead 指示 lib 暂不重建，不以此判红。

### 4.2 独立探针
- 文件：`dsh-plugin/lysmor-companion/.out/rev-m7-1/rereview-probe.mjs`；结果：`.out/rev-m7-1/rereview-probe-result.json`。
- 结果：**64/64 pass，0 fail**（另有 2 条 `observations` 记录 status reject 回退：`startVad-status-reject` 与 `startVad-status-reject-engine`）。
- 覆盖：
  - 引擎真实 `onMessage` + 真实 `src/barge.js`：a 冒烟（other 3s、resume 精确 3560、静音复位、新 owner 段）、b owner 时序、c 无 provider/throw/reject/非法字符串/越界/仅 score/array + 永不 resolve 超时、d wakeWord、e 显式 disabled 与晚注入 disabled、f 非播放/240ms backchannel、g 静音清 suppress、h close 清定时器且无回调、i pending→other 丢弃暂存 suspend、j pending→静音晚解析忽略、k suppress 期间 ASR final 带 PCM、m threshold 0.8/timeout 120 与 downsample 抛错 unknown。
  - 真实执行切出的 `startVad`（VM stub）：n1 status pending 不创建 getUserMedia/引擎；resolve enabled=false + rejectThreshold 0.8 + timeout 120 → 注入值精确；接入真实引擎 → probe 0 + 旧 suspend/commit；n2 enabled=true 注入；n3 缺省默认；n4 reject 观察；n5 挂起后晚返回仍先注入 disabled 再创建引擎。
  - 全程记录 `/config` 调用：`fetchCalls=[]`（引擎 sandbox 注入 `API.config` 与 `fetchJson` stub 仍为 0）；startVad 只请求 `/__lysmor-companion/voice/status`。

### 4.3 负控（真实变异 → 红 → 原字节恢复 → sha 一致 → 复跑绿）
脚本：`.out/rev-m7-1/rereview-neg.mjs`；备份：`.out/rev-m7-1/rereview-backup-client.js`；日志：`.out/rev-m7-1/rereview-neg-*.txt`。

| 组 | 变异 | 预期/实测结果 | 恢复 |
| --- | --- | --- | --- |
| n1 | `resolveGate` other 无 pending 事件时也立即 `cancelOther()`（`if (hadBaseEvent) cancelOther()` → `cancelOther()`） | `barge-gate.test.mjs` 退出 1：`not ok 2`（a）、`not ok 8`（g）红，`# pass 12 / fail 2`，时序断言命中 | 已恢复，sha 前/后 `F375544B...6AE1EA` 一致 |
| n2 | 删除 `if (!bargeGateEnabled) return` | 退出 1：test e 红（disabled 仍探测），`# pass 13 / fail 1` | 已恢复，sha 一致 |
| n3 | `startVad` 的 `bgCfg.enabled !== false` → `true` | 退出 1：仅 test m 静态断言红（`# pass 13 / fail 1`），13 个行为测试全绿——证明动态覆盖缺口 | 已恢复，sha 一致 |

恢复后复跑 `node --test tests/barge-gate.test.mjs` 退出码 0；最终 `src/client.js` SHA256 为 `F375544BC11CC36BB0D69CE56F68B3F144B0290D505429AD6F589A527A6AE1EA`。

### 4.4 安全/敏感信息核对
- `/voice/status` 变更（`index.js:4324-4332`）只追加 `speaker.probeTimeoutMs`、`speaker.rejectThreshold`（数字且有 clamp）与 `bargeGate.enabled`（布尔）；响应仍走同一 `guardRoute`（`index.js:3321-3342`）。
- 现有测试 `addressee-wiring.test.mjs:652-678` 用真实路由分别验证默认与自定义配置：`bargeGate.enabled` 正确；带 `voice.apiKey='SECRET_SHOULD_NOT_LEAK'` 时响应不含明文，且原始 JSON 不匹配 `/token|serviceUrl/i`；本次全量执行通过。
- 未发现 Stage 1 新增 token/serviceUrl/apiKey 泄漏；`voiceStatus` 原有 `baseUrl`/`keySource` 字段未在本阶段扩展，也非密钥明文。Stage 3 的 `serviceUrl`/`serviceToken` 尚未实现。

## 5. 测试适配与新回归检查
- 测试适配合理：`config.test.mjs` 恢复完整默认对象 deepEqual，新增 bargeGate 缺省/脏值/布尔字符串/引用隔离；`addressee.test.mjs` 仅补默认字段；`addressee-wiring.test.mjs` g 增加真 HTTP 断言；`barge-gate.test.mjs` 14 例非源码假测试（真实切出引擎 + 真实 barge.js + 假时钟）。
- 未发现新引入回归：pending→other/静音/owner、close、suppress ASR、provider 晚注入、非播放态、短 backchannel、Timer 清理、downsample 异常路径均通过独立探针；`suppressOther` 仅跳过 barge 帧驱动，ASR/VAD 持续 feed 且 final 携带 PCM。
- 剩余风险：① H2-R（status 失败 fail-open）需修；② M3-R 动态测试缺口；③ `config.js` 与 `addressee.js` 仍有同值 bargeGate 默认常量双源（已有 full deepEqual 防线，Low/卫生）；④ `startVad` 原有 `/voice/status` fetch 无超时（预存行为，pending 期间不创建引擎、不会中途激活门控；本阶段不要求改动，但可记录）。

## 6. 下一步
1. 实现者修 H2-R：`/voice/status` 失败/错误响应时 `bargeGate.enabled` 必须为 false（fail-closed 到旧路径、不探测）；补动态回归测试，更新 test m 断言。
2. 复跑定向 204、全量 924、独立探针 n1/n4/n5 与至少 2 组负控；确认 `src/client.js` 新 sha 及 lib 待 lead 重建。
3. 修完提交复审；当前不进入 Stage 2。

## 7. 附件（均在 `.out/rev-m7-1/`）
- `rereview-probe.mjs` / `rereview-probe-result.json`：64 项独立探针与 observations。
- `rereview-backup-client.js`：负控前 `src/client.js` 原字节（sha `F375544B...6AE1EA`）。
- `rereview-neg.mjs` / `rereview-neg-*.txt`：3 组真实变异负控及恢复日志。
- 上轮产物 `probe.mjs`、`probe-result.json`、`real-*.txt` 仍在。


## 8. 二次复核：H2-R / M3-R 关闭，最终结论 pass

> 复核对象：实现者最终返工后的 `src/client.js`（SHA256 `C4C8C69031309DBEE6537E9FB4EEE270E713A2EF949F5D3BB1A1FFC3079A299D`）与 `tests/barge-gate.test.mjs`（14→17 例）。
> 与上一轮备份 `rereview-backup-client.js`（`F375544B...6AE1EA`）逐行 diff：仅 `src/client.js` 17 行新增/6 行删除（新增 `resolveBargeGateStatus`，改写 `startVad` 注入）；其余源码未变。
> 本节结论覆盖 §1 的首轮 needs_revision；§1–§7 保留为第一轮复核记录。

### 8.1 结论

**最终结论：pass。**

| 项 | 结论 | 说明 |
| --- | --- | --- |
| H2-R | ✅ 已关闭 | `/voice/status` 失败/错误/缺字段/非对象一律 fail-closed 为 `bargeGate.enabled=false`；只有请求成功且明确 `enabled===true` 才启用探测。上一轮 n4 复现路径不再成立（probe 0 次、旧 suspend/commit）。 |
| M3-R | ✅ 已关闭 | test n 真实执行 helper 表驱动；test o 将 helper 输出注入真实引擎；test p 真实执行 `startVad` 切片覆盖 pending/reject/`{ok:false}`/非 JSON/缺 addressee/成功 disabled/成功 enabled，并把捕获 opts 送真实引擎；test m 改为断言 helper 调用并禁止旧表达式。14→17 例。 |
| Stage 1 H1/M1 回归 | ✅ 无回归 | `src/index.js:4319-4335` 状态路由仍同步下发数值+布尔白名单，经 `guardRoute`；引擎与 `startVad` 无 `/config` 请求；`tests/addressee-wiring.test.mjs` 14/14 通过。 |
| 剩余阻塞项 | 无 | 仅低风险卫生/既有观察，见 §8.4。 |

### 8.2 H2-R 核验（fail-closed）

- 代码位置：`src/client.js:670-679` 顶层 `resolveBargeGateStatus(st)`；`:4344-4360` `startVad` 在 `fetchJson(API.voiceStatus).catch(()=>null).then(st => ...)` 内调用 `gateCfg = resolveBargeGateStatus(st)`，再注入 `createWorkletVadEngine`。
  - `ok = !!(st && typeof st === 'object' && st.ok !== false)`；`addressee`/`bargeGate`/`speaker` 均要求对象。
  - `enabled = !!(bg && bg.enabled === true)`：null、reject、非 JSON 字符串、`{ok:false}`、缺 `addressee`、缺 `bargeGate`、`enabled:false`、`'true'`、`1` 全部为 false。
  - `rejectThreshold` 仅有限数字且 0..1，否则 0.45；`probeTimeoutMs` 仅有限数字，四舍五入并 clamp 10..1000，否则 150。
  - 旧的 `bgCfg.enabled !== false` 已从 `src/client.js` 完全移除（test m 全文件断言）。
- 独立探针 `final-probe.mjs`（上轮 `rereview-probe.mjs` 更新版）**99/99 pass**：
  - helper 16 组表驱动用例全过；`startVad` 切片实际注入值：`reject` → `{bargeGate:{enabled:false},speaker:{rejectThreshold:0.45,probeTimeoutMs:150}}`，`speakerProbeTimeoutMs=150`。
  - 上轮 n4 精确场景 status reject：`engineCalls=1`，注入 `enabled=false`；送入真实引擎并挂 provider，3s voiced 后 **`probeCalls=0`**，事件 `duck@3000 → suspend@3560 → commit@5560`，`resume=0`，`timers=0`，speech 最终未 ducking/suspended。上一轮 `probeCalls=1` 已不再复现。
  - status pending：先不调用 getUserMedia、不创建引擎；晚返回后先归一配置再创建引擎，无中途激活窗口。成功 `enabled=false`（含自定义 speaker）→ 注入 false、probe 0、旧 suspend/commit；成功 `enabled=true`（含自定义 speaker）→ 注入 true、probe 1、other 不打断且 resume 精确 3560ms。
  - 额外失败形态（`{ok:false,enabled:true}`、`<html>403</html>`、缺 addressee、`enabled:'true'`）均注入 false/defaults，真实引擎 probe 0、旧 suspend/commit、timer 0。

### 8.3 M3-R 核验（动态测试 + 真变异负控）

- 测试结构：`tests/barge-gate.test.mjs`（811 行，17 例）：
  - test m（`:654-675`）：断言 `startVad` 调用 `resolveBargeGateStatus(st)`、无旧 `bgCfg.enabled !== false`、helper 读字段/默认 0.45、index 路由含 `bargeGate`/`rejectThreshold`/`probeTimeoutMs`。
  - test n（`:677-695`）：在 `vm` 中加载真实 helper 切片，10 组输入/期望表驱动覆盖 null/undefined/字符串/数字/`ok:false`/缺 addressee/非法 speaker/非布尔 enabled。
  - test o（`:697-748`）：helper 输出 → 真实引擎；null 配置时 provider 0 且旧 suspend/commit；成功 enabled=true 时 probe 1（5120 样本）、resume 3560、timer 0。
  - test p（`:750-811`）：真实执行 `startVad` 切片（VM 沙箱注入真实 helper + 引擎接收器）；覆盖 pending 不建引擎、reject/`{ok:false}`/非 JSON/缺 addressee/成功 disabled/成功 enabled；每个 case 把实际捕获 opts（`bargeGate`/`speaker`/顶层 timeout）送入真实引擎，验证 probe 0/1、旧/新路径、resume 时间、`activeTimers()===0`。
  - test m 仍是静态断言，但已不再反向固化旧回退；n/o/p 承担行为判别，m 仅作为接线快速检查。
- 真实变异负控（`final-neg.mjs`，每次改坏 → 跑 `tests/barge-gate.test.mjs` → 恢复原字节并校验 SHA）：

| 负控 | 变异 | 失败用例（exit 1） | 结果 |
| --- | --- | --- | --- |
| n1 | helper `enabled` 改回 `!!(bg && bg.enabled !== false)` | 仅 n（1 fail） | 符合预期；`ok` 与 `addressee` 两层闸门仍挡住失败响应，n 的非布尔 `enabled:'true'` 用例精准抓住该回退。 |
| n2 | helper `enabled = true` | n、o、p 全红（3 fail） | 符合预期；直接证明失败路径启用探测时三个层次都会拦。 |
| n3 | `startVad` 的 `var gateCfg = resolveBargeGateStatus(st)` 替换为固定 `enabled:true` 默认值 | m、p（2 fail） | 符合预期；证明 m 的接线断言与 p 的真实切片都承重。 |

- 恢复后 `src/client.js` SHA256 仍为 `C4C8C69031309DBEE6537E9FB4EEE270E713A2EF949F5D3BB1A1FFC3079A299D`（与初始备份一致），最终 `node --test tests/barge-gate.test.mjs` exit 0（17/17）。
- 说明：n1 仅 n 变红并非覆盖缺口——helper 对失败响应有 `ok`/`addressee` 前置短路，仅将 `=== true` 改为 `!== false` 不会重新打开 reject/`ok:false` 路径；n 的畸形非布尔字段用例覆盖了该残余差异，n2/n3 则覆盖“直接强制启用”和“绕过 helper”两类高风险回退。

### 8.4 测试计数与无回归

| 命令 | 结果 |
| --- | --- |
| `node --test tests/barge-gate.test.mjs` | 17 tests / 17 pass / 0 fail，exit 0 |
| `node --test tests/addressee-wiring.test.mjs` | 14 tests / 14 pass / 0 fail，exit 0 |
| `node --test tests/` | 927 tests / 926 pass / 1 skip / 0 fail，exit 0（约 51.47s） |
| `node .out/rev-m7-1/final-probe.mjs` | 99 / 99 pass，0 fail，exit 0 |
| `git diff --check` | 无输出，exit 0 |

- 与上一轮全量 924 tests / 923 pass / 1 skip 相比，净增 3 例，正好是新增 n/o/p；无既有用例丢失或跳过变化。实现者自报 927/926/1 skip 与独立复跑一致。
- 定向与全量运行无挂起、无未处理拒绝/未清理定时器告警；test p 每个分支都断言 `h.activeTimers()===0`，startVad pending 未解析的 deferred 也在每个用例内 resolve/reject 完成。
- `src/index.js:4319-4335` `/voice/status` 仍为 `guardRoute` 包裹，响应仅包含 `voiceStatus(cfg)` 与 `addressee:{speaker:{probeTimeoutMs,rejectThreshold}, bargeGate:{enabled}}`（数值与布尔白名单）；H1/M1 的“引擎不拉 `/config`、只在创建引擎前同步注入”未回归。独立探针与 test m 均确认 fetch 列表只有 `/voice/status`、无 `/config`。

### 8.5 非阻塞观察 / 交接

- `lib/client.js`（SHA256 `030A85F5...4D335C8`）仍为旧构建产物，未包含本轮 `src/client.js`（`C4C8C690...A299D`）；按 lead 约定不属于本次复核失败项，pass 后由 lead 重建并核对。
- 当响应 `ok:true`、`addressee.speaker` 合法但缺 `bargeGate` 时，helper 返回 `enabled:false`（不探测），同时保留合法的 speaker 阈值/超时而非重置 0.45/150；门控已关闭，无行为风险。若未来要求整包默认值可另议。
- 既有观察不变：`/voice/status` fetch 无超时（预存行为；pending 不会中途创建引擎/激活门控）；`config.js` 与 `addressee.js` 仍保留同值 bargeGate 默认常量双源（已有 full deepEqual 防线，Low/卫生）。
- 工作树：本轮仅实现者预期修改的 `src/client.js`、`tests/barge-gate.test.mjs` 等文件 + 本报告与 `.out/rev-m7-1/` 产物；本次复核未改 src/tests/其它 docs，未提交 git；`src/client.js` 最终 SHA 与实现者报告/备份一致。

### 8.6 本轮复核产物（`.out/rev-m7-1/`，未入 git）
- `final-probe.mjs` / `rereview-probe-result.json`：99 项最终独立探针（0 fail）；`rereview-probe-result-round1.json` 保留上一轮 64 项结果。
- `final-backup-client.js`：本轮原始 `src/client.js` 字节（`C4C8C690...A299D`）。
- `final-neg.mjs` / `final-neg-result.json` / `final-neg-*.txt`：3 组真实变异负控、基线/恢复后绿跑日志。
- 上一轮 `rereview-probe.mjs`、`rereview-backup-client.js`、`rereview-neg*` 仍保留作对照。
