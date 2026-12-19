# Lysmor 2026-12-18 收口独立审计（Closure Audit）
> **文档状态：review（审查/验收记录，非规范）** · 主题归口与最终状态见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)

- 审计人：`closure-auditor`（独立审计，不参与实现）
- 审计对象：`D:/DSH-PLUGIN/Lysmor`，分支 `fix/minimal-verify-repairs`，HEAD `47d6bfd`，外加工作树中 **2026-12-18 09:42 并发出现的未提交改动**（见 §4.6）。
- 约束遵守：仅新增本报告文件；未修改 `src/`、`tests/`、其它 `docs/`、profile、`data/`、`runtime/` 或模型；未提交 git；临时探针/日志全部在 `dsh-plugin/lysmor-companion/.out/closure-audit/`。

## 1. 结论

**未完全闭环，当前不建议直接以「已提交可发布」口径对外宣布（conditional: 修掉/书面接受 M-1 并提交当前工作树后，可发布）。**

- 功能与审查链基本闭环：M7 Stage 1（barge 说话人门）、Stage 2（H-4 `voice.speakMaxChars`）、Stage 3（本地声纹 HTTP 侧车桥）均有设计、两轮审查 PASS、负控和实现；全量测试本轮实测 **965 tests / 964 pass / 1 skip / 0 fail（exit 0，59.7s）**，`src↔lib` 当前 **42/42 SHA256 一致**。
- 但仍有 1 个真实的客户端竞态缺陷（M-1，预存于 `startVad` 的异步链，M7 Stage 1 让该链承担门控注入后更值得修）：用户在 `/voice/status` 或 `getUserMedia` 未返回前重复点击开始通话，会启动两路麦克风采集，只跟踪最后一路，第一路 stream 与 AudioContext 永不释放；`herVoiceMode` 的 409 结果也未被 `startVad` 采纳。
- 工作树当前有 5 个已修改但未提交文件（`.github/workflows/check.yml`、`.gitignore`、`src/config.js`、`lib/config.js`、`tests/config.test.mjs`），它们是审计期间并发落下的修复（CI 增加 plugin job、configMeta 增加 addressee/voice 项、.gitignore 忽略 data/runtime 备份）。这些修复方向正确，但**尚未提交**，发布前必须纳入提交并跑一次最终全量。
- 其余为 Low 级文档/配置 UI/边界加固项，不阻塞默认配置（`addressee.speaker.provider='none'`、`voice.speakMaxChars=800`）运行。

## 2. 阻断 / 高 / 中 / 低问题清单

### M-1｜Medium（发布前修，或由 lead 书面接受）｜`startVad` 缺 in-flight 取消/单飞保护，重复启动泄漏麦克风流；host 409 不阻止采集
- 位置：`dsh-plugin/lysmor-companion/src/client.js:4431-4598`（`startVad`），尤其 `4433` 只查 `handsRef.current`、`4438` fire-and-forget 调 `herVoiceMode(ck)`、`4442` `/voice/status` 无超时、`4461` `getUserMedia` 异步、`4464-4470` 才设置 `vadRef`/`handsRef`/`callKind`；`src/client.js:2956-2983` `herVoiceMode` 宿主 409 只回退 `HER_CTL.mode`，`startVad` 未等待结果。
- 证据：本轮独立 VM 探针 `.out/closure-audit/probe-startvad-race.mjs`（真实切片 `startVad`，status 挂起时连续调用两次）：`fetchCalls=2`、`getUserMediaCalls=2`、`engineCalls=2`、`streams=2`、`streamStops=0`、`enginesClosed=1`、`vadRefIsLast=true`。即第一路 engine 因 `vadRef` 被覆盖而关闭，但第一路麦克风 stream 与 `AudioContext` 未 `finishTracks`/`close`，永久存活；`vadRef`/`handsRef` 仅指向第二路。触发条件：首次权限弹窗或 `/voice/status` 慢时快速点两次语音/视频按钮（此时 `herCallOn()` 仍为 false，按钮/`HER_CTL.call` 仍走再次 `startVad`）。
- 影响：重复麦克风采集/隐私与资源泄漏；Host 侧已因别的 session 持有租约返回 409 时，客户端仍可能启动本地采集并继续发 `/voice/asr`（该路由不校验 lease），破坏 `voice/session-mode` 的单通话互斥承诺。属预存缺陷，但 M7 没有消除且 Stage 1 rereview 只覆盖了 pending 不建引擎，未覆盖 pending 期间重复启动/挂断。
- 建议修法：`startVad` 增加同步 in-flight/cancel token（进入即置 `handsRef.current = true` 或独立 `startingRef`，`endCall/stopVad` 取消 token 并释放已拿到的 stream/actx）；`await herVoiceMode(ck)`，返回 false/409 则终止并提示；给 `/voice/status` fetch 加超时/Abort；拿到 stream 后先检查 token 再创建 `AudioContext`/引擎；`createWorkletVadEngine` 的失败/取消路径统一 `finishTracks(stream)` + `actx.close()`。补动态回归：status pending 时二次开始、pending 时 hangup、status 超时/409。
- 是否必须发布前修：**建议必须修**（改动局部、可测；若 lead 判定为已接受风险，需在发布说明明确）。

### L-1｜Low（非阻塞，建议跟进）｜configMeta 仍有配置 UI 缺口与死配置；新增项与范围不完全对齐
- 位置/事实（当前工作树，含 09:42 并发补丁）：`src/config.js:797-930` configMeta 已加入 `addressee` 分组与 `voice.speakMaxChars` / `voice.streamSpeak` / `voice.graceMs`（补丁前 HEAD `47d6bfd` 这些均缺失），但：
  1. `voice.tts.concurrency`（`src/config.js:188`）、`voice.tts.cacheSize`（`:189`）只在 `NUM_RANGES` 出现，全 `src/` 无消费者——是死配置；实际生效的是 `playback.concurrency`（`src/index.js:4907-4908`），而它也不在 configMeta；
  2. configMeta 的 `voice.graceMs` 范围写 `max: 2000`（`src/config.js:879`），而 `NUM_RANGES` 允许 `[0,5000]`（`:184`），UI 输入 3000 会被浏览器 min/max 限制/与 API 语义不一致；
  3. `gate.*`、`talk.*`、`progress.*`、`context.*`、`interrupt.*`、`memory.*`、`presence.*`、`obs.*`、`voice.asr.mode/preview/previewMinMs/reopenMs/maxBytes`、`voice.design.lockPrompt`、`voice.tokenPlanBaseUrl` 等仍未在配置页暴露（部分为回滚/内部项，可只文档说明）。
- 影响：普通用户无法从「系统」配置页改朗读并发/缓存/回滚开关，只能改 `~/.dsh/lysmor-companion/config.json` 或 POST `/config`；死配置会误导维护者以为调了 TTS 并发。配置 API/文件路径本身可用，UI 表单以完整 `config` 初始化并回存，不会丢隐藏字段（`src/client.js:2700-2704,2755-2766`）。
- 建议修法：给 configMeta 增加 `voice.tts.concurrency`/`cacheSize`/`playback.concurrency`（或删除死配置并在文档标 deprecated）；`graceMs` 的 UI max 改 5000 与归一一致；把常用回滚开关补成 boolean/number 项；补 configMeta 表驱动测试（当前工作树已有 addressee/voice 项测试，但未覆盖 `tts.concurrency`/`playback.concurrency`/`graceMs` 上下限一致性）。
- 是否必须发布前修：**否**（非阻断；但本次任务点名的 `tts.concurrency` 仍未闭环，建议同批修）。

### L-2｜Low（非阻塞，建议跟进）｜声纹侧车部署/文档入口不完整；插件 README 仍为 v0.1
- 位置/事实：`dsh-plugin/lysmor-companion/README.md` 全文仍是 v0.1 骨架文档，未提语音/TTS/ASR、M2-M7、`voice.speakMaxChars`、`addressee`、`bargeGate`、speaker probe/bridge，也未写 `speaker_service.py` 启动与 `people/voices.npz + people.json` 登记步骤；部署说明只出现在 `docs/research/2026-12-18-m7-improvements-design.md:90-92`、`docs/review/v4-progress.md:156-165` 与 `speaker_service.py` 文件头 docstring（S3-10 已被首轮记为 Info）。`scripts/services.ps1`、`setup/`、`config/`、根 `.cmd/.json` 均未引用 `speaker_service|speakMaxChars|addressee|bargeGate|voiceprint|wespeaker`（grep 0 命中）；`scripts/` 无侧车启动入口。
- 现状证据：本机 `C:/Users/Administrator/AppData/Local/Programs/Python/Python311/python.exe` 3.11.9 已装 `onnxruntime`/`librosa`/`soundfile`/`numpy`，模型 `code/lab/voice/models/wespeaker_resnet34.onnx` 存在（26,534,127 B，SHA256 `9FEA6516...E056A1` 与台账一致）；`people/` 不存在（未登记 owner 声纹），因此按当前本机状态即使用 `provider='http'` 启动侧车也只会降级 `available:false / no_enrollment`；默认 `provider='none'` 不受影响、额外常驻 0 MB。
- 影响：默认配置可完整运行；启用声纹/barge 门需要用户自行读设计文档并手工起 Python 侧车、准备模型与登记，缺少产品 README/脚本入口，易误以为开箱即用。
- 建议修法：更新插件 README（语音/打断/声纹配置、默认值、安装/重启/验证步骤、模型与 people 许可/隐私边界）；在 `scripts/services.ps1` 或 setup 增加可选 `speaker_service` 启动/健康检查入口（默认不启动，保持 0 MB）；configMeta 已含 provider/serviceUrl 等字段可继续使用。
- 是否必须发布前修：**否**（设计已注明手工部署；建议发布前至少补 README）。

### L-3｜Low（非阻塞，安全/口径加固）｜`serviceUrl` 允许任意 http(s) 远端地址，与「本地侧车/不发云端」口径不一致；GET /config 原样返回带查询串的 serviceUrl
- 位置：`src/config.js:140-150` `isValidSpeakerServiceUrl` 仅校验协议 http/https、无 user:pass、有 hostname；不限制 loopback/私网，允许公网地址。`src/index.js:4550-4566` 会把客户端上传的音频 base64 POST 到该地址。`src/index.js:3658-3659` GET `/config` 用 `redactSecrets`，仅按敏感键名遮蔽，`serviceUrl` 非敏感键：如 `http://127.0.0.1:8765/verify?token=SECRET` 会被 `isValidSpeakerServiceUrl` 接受并在 GET /config 明文回显；S3-05 只覆盖了带 user:pass 被拒绝的 URL。
- 影响：默认 `provider='none'` 不触发；但一旦配置服务地址，管理员可能误以为只走本地而实际把语音发送到远端；查询串中的凭据会在 `/config` 响应/UI 出现。配置写入本身经 `guardRoute`（同源/loopback/token）保护，不构成未授权 SSRF。
- 建议修法：`isValidSpeakerServiceUrl` 增加 loopback/127.0.0.1/::1/localhost 白名单（若产品承诺仅本地侧车），或明确文档化「允许远端，需自担出网风险」；拒绝 URL query 中的敏感键或返回/日志统一脱敏 `serviceUrl` 的 query/userinfo；加单测。
- 是否必须发布前修：**否**（默认关闭路径；建议在启用侧车前补）。

### L-4｜Low/Info（非阻塞）｜文档与代码口径漂移（方案文档旧段落未随 M7 更新）
- 位置：`docs/research/2026-12-18-full-duplex-interjection-solution.md:323-336`（明确不做「barge 帧说话人门」「voice.speakMaxChars/摘要/前 N 字优化」「configMeta addressee UI 分组」）、`:389`（H-4 本轮不做）、`:440-448` 仍列旧非目标；但同文件 `:449-455` M7 附录与 `docs/research/2026-12-18-m7-improvements-design.md:85-104`、提交 `96abe92`/`fc31589`/`f4ba613` 已落地 barge 门/H-4/声纹桥，且当前工作树已加部分 configMeta。另 `src/client.js:805` 注释仍写 `addressee.bargeGate.enabled !== false`，实际实现为 `=== true` fail-closed（`client.js:760,832-833`）。
- 影响：维护者/验收人读旧段落会误判「未做」或误读默认回退语义；不影响运行时。
- 建议修法：更新方案文档旧条目为「M7 已落地，见附录」，修正 client 注释；发布说明以最新设计基线+台账为准。
- 是否必须发布前修：**否**。

### L-5｜Info（非阻塞，防御性）｜barge gate pending 态遇 base commit 后静音会遗留 ducked（按当前阈值不可达）
- 位置：`src/client.js:1016-1020,1147-1153`；`src/barge.js:12,50-60`。若 `gate==='pending'` 时 base 已发 `suspend` 且随后 `commit`，`commit` 被暂存且 base 进入 `committed`（之后 frame 恒 null）；若在 probe 超时前出现静音帧，`resetGateSegment()` 清 `ducked=false` 但不调用 `onBargeResume`，base 也不再发 resume，SPEECH 会保持 duck。按现行常量首 probe 在 ~300ms 启动、超时上限 1000ms，而 base commit 约在 2500ms（500ms suspend + 2000ms），**当前配置窗口内不可达**；仅作为未来调阈值时的防御项。
- 建议：pending→静音路径若 `ducked` 未恢复则调用 `onBargeResume`/`onBargeSuspend` 对称清理，或让 pending 同时记录 duck 状态；补一条假时钟用例。
- 是否必须发布前修：**否**（当前不可达）。

## 3. 明确非目标 / 未实测项

- 真实浏览器外放/耳机 AEC、真实麦克风旁人对白 A/B、真实 TTS 播放中打断、真实宿主 T 线/O4 端到端联调：**未执行**（设计与 M7 均列为未执行验收边界，不伪造）。
- 真实声纹 EER/ROC、短语音/情绪/跨设备校准、真人声纹登记：**未实测**；本轮仅确认模型文件/依赖存在与缺登记降级，未跑真实评分。
- 模型加载后的常驻内存未重新实测；台账已有「降级模式 23.8MB WS / 13.7MB Private；加载模型后未实测」口径，本报告不重复宣称。
- 明确非目标（设计/方案已列，不作为漏洞）：pending-turn 1.5s 合并、多标签页并发/按 (session,epoch) 隔离、awaitingReply 答「好」语义改造、在线 diarization/声学 KWS/云声纹 API/强制唤醒词、绕过 DSH 直连 LLM 回答 O4、T 线真实宿主隔离修复、回声风险自动测量/自动设置高 echoRisk、「小满」子串误命中校准。
- 未在本轮执行：真实 browser/DSH 宿主重启后的 UI 手测、`python -m unittest discover -s tests` 根 Python 全量（本轮仅验证插件 `node --test tests/` 与其中 Python 侧车自动化 2 例实际执行）、模型加载内存复测、`people/` 登记流程。

## 4. 测试与证据记录

### 4.1 全量测试
- 命令：`cd dsh-plugin/lysmor-companion && node --test tests/`（并发补丁后复跑）
- 结果：**965 tests / 964 pass / 1 skip / 0 fail / 0 cancelled，exit 0，duration_ms 59711.27**；日志 `.out/closure-audit/full-test-after-patch.log`。
- 补丁前首跑（HEAD+旧工作树）：**964 tests / 963 pass / 1 skip / 0 fail，exit 0，55.7s**；日志 `.out/closure-audit/full-test.log`。两者差异为并发补丁新增 1 条 configMeta 测试。
- 唯一 skip：`集成：真实会话目录（仅 LYSMOR_SESSION_DIR 时） # SKIP 未设置 LYSMOR_SESSION_DIR（CI 上没有真实会话日志）`，与 M7 无关。
- 定向：`node --test tests/config.test.mjs` → **27 tests / 27 pass / 0 fail**（补丁后）。

### 4.2 src ↔ lib / 构建
- 补丁后重新核对：`src` 42 文件、`lib` 42 文件，**BAD=0（全部 SHA256 一致，无 missing/extra）**。首次哈希检查恰逢并发写 `src/config.js` 与 `lib/config.js`，出现短暂 mismatch；等待落盘后复检一致。
- `node build.mjs` 为逐文件复制（`build.mjs`），不删除 lib 中多余旧文件；当前无多余文件。

### 4.3 独立探针
- `.out/closure-audit/probe-startvad-race.mjs`：真实 `startVad` 切片 + VM，status 挂起期间调用两次 `startVad('voice')`；输出：
  `while status pending: fetchCalls=2 getUserMediaCalls=0 engineCalls=0 handsRef=false`
  `after status resolve: getUserMediaCalls=2 engineCalls=2 streams=2 streamStops=0 enginesClosed=1 vadRefIsLast=true`
  断言 PASS，证明 M-1 的双启动与麦克风流/AudioContext 泄漏；第一路 engine 因晚到检查关闭，但 stream 未停止。

### 4.4 安装/profile 与运行环境
- Profile 符号链接：`~/.dsh/profiles/desktop/node_modules/dsh-lysmor-companion` 与 `~/.dsh/profiles/web/node_modules/dsh-lysmor-companion` 均 `SymbolicLink -> D:\DSH-PLUGIN\Lysmor\dsh-plugin\lysmor-companion`；两 profile 的 `package.json` 均为 `link:D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion`。`cordis.yml`/`cordis.patch.yml` 未直接出现 `lysmor`（插件通过自身 `package.json.dsh.bundle.patch`/依赖装载）；未改 profile，未重启宿主。
- Python 侧车：系统 Python 3.11.9（显式路径）已装 `onnxruntime`/`librosa`/`soundfile`/`numpy`；`code/lab/voice/models/wespeaker_resnet34.onnx` 存在，SHA256 `9FEA6516D7AD6BF0A76C7689F5A49B65D330FAD6DDE96C91BB4435FFBFE056A1`；`people/` 不存在（无 owner 登记）。全量测试中 `speaker-service-python.test.mjs` 2 例实际执行通过（未 skip）。

### 4.5 工作树与待清理项（只读核查，未删除）
- `git status --short`（审计结束前）：`M .github/workflows/check.yml`、`M .gitignore`、`M dsh-plugin/lysmor-companion/lib/config.js`、`M dsh-plugin/lysmor-companion/src/config.js`、`M dsh-plugin/lysmor-companion/tests/config.test.mjs`；外加本报告文件（审计只写此文件）。未提交。
- `.gitignore` 当前已由并发改动加入 `data/`、`runtime/fish_runtime.bak-*/`（以及原有 `code/lab/voice/models/`、`people/`）：`git check-ignore -v` 验证 `data`（64 文件 / 846,078 B）、`runtime/fish_runtime.bak-20261214-162918`（50 文件 / 942,278 B）、模型、people 均被忽略；`git ls-files data` 无输出（`data/` 不被跟踪），runtime 下仅正常源码文件被跟踪。**未删除任何 `data/` 或备份；清理/提交/推送由 lead/用户决定。**
- 并发改动核对：`.github/workflows/check.yml` 新增 `plugin` job（Node 22 + Python 3.12：`node build.mjs` → `git diff --exit-code -- lib` → `node --test tests/`），方向正确，补上了原 CI 不跑插件测试/不校验 lib 漂移的缺口；该修复尚未提交。`config.test.mjs` 新增 configMeta 测试断言 15 个新 key 与 serviceToken password/mask，27/27 通过。

### 4.6 证据文件
- `dsh-plugin/lysmor-companion/.out/closure-audit/full-test.log`（补丁前 964/963/1/0）
- `dsh-plugin/lysmor-companion/.out/closure-audit/full-test-after-patch.log`（补丁后 965/964/1/0）
- `dsh-plugin/lysmor-companion/.out/closure-audit/probe-startvad-race.mjs`（M-1 独立探针）
- `dsh-plugin/lysmor-companion/.out/closure-audit/m7-client.diff`（M7 client diff 参考）

## Lead 处理结果（2026-12-18）
- **M-1（Medium）已修复**：`src/client.js` 的 `startVad` 在 `/voice/mode`、`/voice/status`、`getUserMedia` 任何 await 前同步占位 `v` + `handsRef.current=true`（单飞），重复点击直接返回；`herVoiceMode(ck)` 改为 await，返回 `false`（409/无 sid）时不拉 status、不请求麦克风；每个 await 后检查 `v.closed/vadRef`，`stopVad/endCall` 可取消 pending，晚到的 `getUserMedia` stream 会 `finishTracks` 释放、晚到的 engine 会 `close()`；异常统一 `stopVad()` 清理并提示。独立探针 `probe-startvad-race.mjs` 修复前 `getUserMediaCalls=2/streams=2`，修复后 `fetchCalls=1/getUserMediaCalls=1/streams=1`（探针按旧缺陷断言 `1 !== 2` 即证明已单飞）。新增 `tests/startvad-singleflight.test.mjs` 8 例（status pending 双击、getUserMedia pending 双击、两种 pending 取消、mode false、mode pending、reject 后重试、stopVad 清理/晚到 engine 关闭），注册到 `tests/index.js`。
- **配置面板补齐**：`configMeta` 新增 `addressee` 分组（14 项，含 `speaker.serviceToken` password 脱敏回显）与 `voice.speakMaxChars`/`streamSpeak`/`graceMs`、`playback.concurrency`；`graceMs` 面板范围对齐 config 0..5000；新增 config 测试。
- **安全 Low 收紧**：`isValidSpeakerServiceUrl` 仅允许本机回环（127.0.0.1/localhost/::1，含 127.x）http/https，拒绝账号密码、query、hash；配置归一/状态/端点三处共用，带 query 的旧 URL 不再泄漏；测试更新。
- **CI / 忽略项**：`.github/workflows/check.yml` 新增 `plugin` job（Node 22 + Python 3.12：build → lib 零漂移 → `node --test tests/`）；`.gitignore` 忽略 `data/` 与 `runtime/fish_runtime.bak-*/`（保留本机数据/备份，不删除；models/people 已忽略）。
- **文档**：README 补 M7 功能/配置/侧车安装与内存说明；方案文档旧「barge 门未实现 / speakMaxChars 后续非目标」口径已更新为 M7 已落地，并更新内存实测数字。
- **验证**：M-1 修复后定向 `barge-gate/speaker-bridge/voice-client/m5-wiring/playback-client` 86/86；`config/speaker-bridge/startvad-singleflight/barge-gate` 68/68；新增 startvad 8/8；最终全量（重建 lib 后）见 v4-progress 收口记录。
