# 社交未接线项全部接入 · 独立全场景验收报告（2026-12-18，R2/R3 复核最终修订版）
> **文档状态：review（审查/验收记录，非规范）** · 主题归口与最终状态见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)

- 验收人：`wiring-acceptance`（独立非作者 QA；只写测试探针/证据与本报报告，未修改任何生产源码、生产测试、其他文档或合同）
- 验收时间：第一轮 2026-12-18 18:45–19:00；第二轮（独立评审修复后复验）19:13–19:25；**第三轮（R2 残留修复 + R3-M1 修复后最终复验）19:26–19:38（Asia/Shanghai）**
- 验收 oracle：[docs/design-social-wiring-contract-2026-12-18.md](../design-social-wiring-contract-2026-12-18.md) §0–§5；[docs/design-social-profiles-and-network-2026-12-18.md](../design-social-profiles-and-network-2026-12-18.md) §5/§6/§7/§9；上一轮 [2026-12-18-social-acceptance-report.md](2026-12-18-social-acceptance-report.md)
- 环境：Windows；Python 3.11.9（`C:\Users\Administrator\AppData\Local\Programs\Python\Python311\python.exe`，numpy 2.4.6 / onnxruntime 1.32.0，用于真实侧车与探针 A/B）；Python 3.12.14（`C:\Users\Administrator\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\python\python.exe`，unittest / 真实 webchat handler / 探针 D 工具入口）；Node v22.23.4；Google Chrome 158.0.8127.108（`--headless=new` + CDP）。全程不联网、不装依赖。
- 隔离与清理：所有服务均使用随机端口 + `%TEMP%` 临时数据根/临时副本，本测试未写入真实 `data/`、`data/state/social` 或 `config.json`（`data/state/house-state.json` 由运行中的 8005 房屋服务持续刷新，非测试写入，详见 R3.3）；未重启/停止当前运行中的 8765 侧车、59201 webchat/DSH 进程；未执行 `git checkout/reset/clean`。探针 A/B/D 均在 finally 中终止自起子进程并删除临时根（三份 evidence 的 `temp_root_cleaned` 均为 `true`）；收尾检查无残留探针临时目录，除原有生产 8765 侧车外无探针进程残留。

> **最终结论（R3-M1 修复后最终复验，19:26–19:38）：PASS（验收通过，0 FAIL，0 阻塞/一般/轻微产品缺陷）。** 独立评审首轮 2 Blocker / 3 High / 6 Medium / 1 Low、复审 R2-M1/R2-M2/R2-L1/R2-L2、最终 R3-M1 均已由非作者独立探针在最终代码上复验：R3-M1 专项 6/6、R2 残留专项 21/21、首轮修复专项 24/24；真实 ONNX 侧车 A 48/48、真实 HTTP + Chrome B 49/49（Chrome 9/9 步骤，含 L-1 校准总大小拦截）、真实 SQLite 抽取 D 32/32；全量 Python 社交 18 模块 284/284 OK、插件 Node 981（980 pass / 1 skip / 0 fail）、social-call-voice 10/10、社交 Node 33/33、`src/lib` 49 文件零差异。真实 `data/state/social` 3 个文件哈希不变、未生成真实 voiceprints/校准/提案/声纹；`data/` 仅运行中 8005 房屋服务持续更新 `data/state/house-state.json`（非测试写入），未重启 8765（PID 203748）/59201（PID 208444）/DSH；临时根与自起进程全部清理。详见文末 [R2 复核（第三轮）](#r2-复核第三轮) 与 [R3 复核（最终，第四轮）](#r3-复核最终第四轮)。

## 第一轮总览（修复前基线，保留历史）

| 场景 | 结果 | 独立探针/命令 | 关键证据 |
|---|---|---|---|
| A1 真实 ONNX 侧车 `/health`、`/embed`、`/diarize` | **PASS** | `probe_a.py`（真实 `speaker_service.py` 子进程，Python311，ONNX 模型） | [A-evidence.json](../../.out/social-wiring-acceptance/A-evidence.json)、[probe_a.log](../../.out/social-wiring-acceptance/probe_a.log) |
| A2 默认关闭：settings、`/call/open`、`/diarize` 无 token、显式 embedding 零写入、`/call/end` 幂等 | **PASS** | `probe_a.py` | 同上 |
| A3 开启识人：真实 ONNX→`/diarize` token→`/call/utterance`→`/call/end`→临时根初识卡/模板/consent；token 一次性与跨通话拒绝 | **PASS** | `probe_a.py`（真 ONNX 合成 WAV 全链） | 同上 |
| A4 拒绝权：拒绝文本 + 同 cluster 新 token + 显式同 cluster 仍 opted_out 零持久 | **PASS** | `probe_a.py` | 同上 |
| A5 主人确认/改绑与拒绝：`/call/confirm` 合并初识卡/绑定 confirmed/称呼解析；另一临时通话 `/call/reject` 隔离模板且不可复活 | **PASS** | `probe_a.py`（确认/拒绝分支用显式合成 embedding，按契约允许） | 同上 |
| B1 人物志 HTTP 守卫（owner 头/Origin/Host/16MB 与 1MB body 限制）、`/social` `/social.js` 200 且元素齐全 | **PASS** | `probe_b.py`（真实 `standalone_webchat.Handler` + `_mk_server` 随机端口；真实 sidecar） | [B-evidence.json](../../.out/social-wiring-acceptance/B-evidence.json)、[probe_b.log](../../.out/social-wiring-acceptance/probe_b.log) |
| B2 真实 HTTP 声纹：consent/enroll（真 ONNX WAV）/无同意拒绝/未校准 match/校准（2 身份×2 合成样本）/match/bind/reject/settings 持久化与非法 patch | **PASS** | `probe_b.py`；真实 ONNX 提取，临时根明确 synthetic | 同上 |
| B3 真实 Chrome headless：选择人物、点击开启并保存 settings、file input 上传 WAV 并点击登记、点击试认；DOM 无向量 | **PASS** | `chrome_probe_b3.mjs`（CDP 真实鼠标点击/文件选择/键盘输入） | [B3-browser-evidence.json](../../.out/social-wiring-acceptance/B3-browser-evidence.json)、[ui-voice.png](../../.out/social-wiring-acceptance/ui-voice.png)、[ui-voice-dom.html](../../.out/social-wiring-acceptance/ui-voice-dom.html) |
| B4 响应/DOM/临时根无向量、无音频文件、无 embedding 文本 | **PASS** | `probe_b.py` + Chrome 探针 | [B-evidence.json](../../.out/social-wiring-acceptance/B-evidence.json) |
| C 插件接线：`social-call-voice.test.mjs` 10 项 + 相关社交套件 + src/lib 同步 | **PASS** | `node --test ...`；hash 逐文件比对 | [node-social-call-voice.txt](../../.out/social-wiring-acceptance/node-social-call-voice.txt)、[node-social-all.txt](../../.out/social-wiring-acceptance/node-social-all.txt)、[C-src-lib-sync.txt](../../.out/social-wiring-acceptance/C-src-lib-sync.txt) |
| D 真实 SQLite 抽取、游标、幂等、失败不推进、dry_run 观察、social_daily/persona_daily/常驻维护接线 | **PASS** | `probe_d.py`（真实 SQLite 两库 + fake llm_call；真实 CLI 子进程） | [D-evidence.json](../../.out/social-wiring-acceptance/D-evidence.json)、[probe_d.log](../../.out/social-wiring-acceptance/probe_d.log) |
| E 全量回归：17 个 `test_social*.py`、全部插件 Node 测试、新测试、src/lib diff | **PASS** | unittest discover；`node --test tests`；独立 social-call-voice；hash 同步 | [py-social-discover.txt](../../.out/social-wiring-acceptance/py-social-discover.txt)、[node-all.txt](../../.out/social-wiring-acceptance/node-all.txt)、[C-src-lib-sync.txt](../../.out/social-wiring-acceptance/C-src-lib-sync.txt) |

**汇总：A 45/45 检查、B 48/48 检查（含 Chrome 8/8 步骤）、D 29/29 检查全部 PASS；E 全量 Python 253/253、Node 981（980 pass / 1 skip / 0 fail）、新插件测试 10/10、相关社交 Node 33/33 全部符合预期。0 条阻塞/一般产品缺陷。**

## 数据保护与边界

- 探针 A/B 的临时根位于 `%TEMP%\lysmor-wire-accept-a-53tk9hzn\{A12,A3,A4,A5,A5B}` 与 `%TEMP%\lysmor-wire-accept-b-pkoe1at2\root`；探针 D 位于 `%TEMP%\lysmor-wire-accept-d-_m3vebe1\{D-main,D-dry,D-empty}`（均已在收尾删除）。
- 真实数据基线/收尾 SHA-256 对比（[baseline-data.sha256](../../.out/social-wiring-acceptance/baseline-data.sha256) vs [after-data.sha256](../../.out/social-wiring-acceptance/after-data.sha256)）：`data/state/social/*` 哈希完全一致；真实 `data/state/social/voiceprints` 目录仍不存在；`config.json` 未变化。唯一变化 `data/state/house-state.json` 的 mtime 为 18:57:05，是既有运行中的 house 服务按墙钟持续刷新（内容含 `now` 与房间时间线），与本次探针无关；本验收未向真实 `data/` 写入任何声纹/校准/提案。
- 未重启/停止现有 8765、59201 或 DSH 进程；探针只启动自己的随机端口临时进程并及时终止。

## A. 真实 ONNX 侧车 + 临时根（独立探针 `probe_a.py`）

**命令**：
```powershell
& 'C:\Users\Administrator\AppData\Local\Programs\Python\Python311\python.exe' -X utf8 .out/social-wiring-acceptance/probe_a.py
```
实际使用的随机端口与临时根（每场景独立根/独立侧车进程，env `LYSMOR_DATA_ROOT=LYSMOR_DATA_DIR=<临时根>`，真实 `code/lab/voice/speaker_service.py --host 127.0.0.1 --port <随机>`，ONNX `wespeaker_resnet34.onnx` + 既有只读 legacy people 登记）：

| 子场景 | 临时根 | 侧车端口 |
|---|---|---|
| A1/A2 | `...\lysmor-wire-accept-a-53tk9hzn\A12` | 54218 |
| A3 | `...\lysmor-wire-accept-a-53tk9hzn\A3` | 54249 |
| A4 | `...\lysmor-wire-accept-a-53tk9hzn\A4` | 54281 |
| A5 确认 | `...\lysmor-wire-accept-a-53tk9hzn\A5` | 54303 |
| A5 拒绝 | `...\lysmor-wire-accept-a-53tk9hzn\A5B` | 54315 |

合成 WAV：16 kHz mono 16-bit PCM 1.8s，分段多频率（基频 220Hz 的 1.0/1.5/2.0/2.5 倍等）+ 3.5Hz 调幅，仅生成于探针内存（B 另存工作区 `.out/.../fixtures/*.wav` 供 Chrome 上传），不写入临时数据根。

### A1 真实 ONNX `/health`、`/embed`、`/diarize` — PASS
- `GET /health` → `{ok:true, available:true}`。
- `POST /embed {audio: <合成WAV base64>}` → 200 `{ok:true, dimension:256, model:'wespeaker_resnet34', model_version:''}`；向量 L2 范数实测 `0.9999999299800884`；确为真实 ONNX 推理（侧车模型与 encoder 加载成功）。
- `POST /diarize {audio}` → 200 `ok:true`，1 个 `kind:'speech'` 片段；递归扫描响应键**无** `embedding`/`vector`/`quality`（`forbidden=[]`）；片段键为 `endMs, kind, owner, ownerScore, personId, profileMatched, score, speakerKey, speakerLabel, startMs, voiceToken`（带 call_id 时才有 `voiceToken`）。

### A2 默认关闭零写入 — PASS
- 新临时根无 settings 文件：`read_voice_settings` 返回 `enabled:false` 默认（默认中文告知文本、notice_version v1、scope `['enroll','auto_update']`、updated_at null）。
- `POST /call/open {call_id:'call_default_off'}` → `{ok:true, enabled:false, effective_enabled:false, policy:null}`。
- `POST /diarize {audio, call_id:'call_default_off'}` → 1 个 speech 段，**无 `voiceToken`**。
- `POST /call/utterance {call_id, embedding:[1,0,...256], speaker_cluster:'v1', duration_ms:1200, quality:0.95, text:'你好', utterance_id:'u_off_1'}` → `reason:'disabled', qualified:false, persisted:false, kind:'disabled'`。
- 临时根在 open/utterance 前后文件集合为空（无 `events.jsonl`/custody/voiceprints/settings/npy/音频）；后续 `SocialStore(root).read_snapshot()` 的 `persons` 为空。
- `POST /call/end` 两次 → 第一次 `{ok:true, ended:true}`，第二次 `{ok:true, ended:false}`，幂等。

### A3 开启识人真实全链（真 ONNX→diarize token→utterance→end→初识卡/模板/consent） — PASS
- 临时根用 `voice_settings.write_voice_settings(root, {enabled:true, notice_text:'验收测试告知：…', notice_version:'v1', scope:['enroll','auto_update']})`；`POST /call/open {call_id:'call_on_acceptance_1'}` → `enabled:true, effective_enabled:true, policy:{notice_ref:'call:call_on_acceptance_1', notice_version:'v1', scope:['enroll','auto_update']}`。
- 对同一合成 WAV 调 `/diarize {audio, call_id}` 两次：两次均 200/`ok:true`、1 个 speech 段、各签发 1 个一次性随机 `voiceToken`（`vtok_…`，两 token 不同）；响应递归无 `embedding`/`vector`/`quality`；两次 token 消费后的 `/call/utterance` 响应 `cluster:'v1'` 稳定；首段 `deferred.match.decision='uncalibrated'`（未校准不确认）、`learning.status='buffered', samples:1, required:2`；第二段 `deferred.enroll.status='queued', samples:2, required:2`。两次响应 `qualified:true, accepted:true, reason:'ok'`，无向量键/长数值数组。
- token 复用：再提交已消费 token → 200 `{ok:false, code:'E_UNKNOWN_TOKEN'}`。跨通话：对 call A 再 diarize 取新 token，用 call B `/call/utterance` 提交 → `E_UNKNOWN_TOKEN`；随后仍由 call A 消费该 token → `reason:'ok', qualified:true`（错通话无法消费，且不误伤原通话）。
- `POST /call/end {call_id}` → `ended:true` + 完整 summary（acquaintance/cards_created/templates_enrolled/…；worker 在 end 时 flush 落盘）。
- 临时根落盘核验（`SocialStore(root)` / `VoiceprintCustody(root)` / 文件扫描）：
  - snapshot `persons` 恰好 1 人：`p_0ed3d79855e7`，`display_name:'初识的客人'`，`provisional:true, status:'active'`，`is_owner:false`，`merged_into:null`。
  - 该人物下模板恰好 1 个 active：`vt_0b858d35787c450e`，`person_id` 同上，`status:'acquaintance', lifecycle:'active', active:true, bind:'self_initial', channel:'default', quality:1.0, model:'wespeaker_resnet34', model_version:''`。
  - consent 恰好 1 条且归属该 provisional 人物：`vc_f793418007a14956`，`status:'no_objection', scope:['enroll'], method:'in_call_notice', notice_ref:'call:call_on_acceptance_1'`，evidence 含 `call_notice`/`call_notice_person` 与 `u3_1/u3_2` 消息引用。
  - 文件仅：`state/social/{.events.lock, events.jsonl, snapshot.json}`、`state/social/voiceprints/{.lock, custody.jsonl, settings.json}`、`state/social/voiceprints/templates/vt_0b858d35787c450e.npy`。**无音频文件**；无 `.npy` 以外向量；所有非 `.npy` 文本无 `embedding`/`vector` 键或 embedding 文本；`events.jsonl` 仅 1 行 524 字节，无 `.wav` 文件名或向量；`snapshot.json`/custody 账本无向量。

### A4 拒绝权 — PASS
- 新临时根启用识人并 seed `p_owner`（阿澈，无模板）；`call_optout_1` `/call/open` → effective_enabled true；`/diarize` 签发 token。
- 第一段 `/call/utterance {token, text:'别记我声音，请不要记录我的声音'}` → `reason:'opted_out', qualified:false, persisted:false`，`label.opted_out:true`，`label.kind:'unknown'`。
- 再次 `/diarize` 拿**新 token**（同 call 同群组 `v1`），提交普通文本“今天天气不错，我们聊点别的” → 仍 `reason:'opted_out', persisted:false, label.opted_out:true, cluster:'v1'`。
- 再用显式 `embedding`（`/embed` 结果）+ `speaker_cluster:'v1'` + 普通文本提交 → 仍 `reason:'opted_out', persisted:false`（验证拒绝状态按群组生效）。
- `/call/end` 后临时根只含 seed 的 `p_owner`：`templates:0`、`consents:0`、无新增初识卡；无音频、无 npy、无 embedding 文本。

### A5 主人确认/改绑与拒绝 — PASS
- 确认分支：新临时根 seed `p_owner`（阿澈，is_owner=true，已设 confirmed direct address 阿澈）与 `p_other`（小林，confirmed），均无声音模板；启用识人；`call_confirm_acceptance` `/call/open` 后用显式合成 256 维向量（rng seed 101）对同一 `speaker_cluster:'v1'` 提交 2 次合格 utterance（duration 1500ms, quality 0.95）→ 临时根自动生成 1 张 provisional 初识卡 `p_087b8ddaf439`。
- `POST /call/confirm {call_id, cluster:'v1', person_id:'p_owner', basis:'synthetic_acceptance_owner_says_ache'}` → 200 `{ok:true, person_id:'p_owner', text:'阿澈', label:{kind:'matched', decision:'matched', text:'阿澈', certainty:'confirmed', provisional:false, person_id:'p_owner', …}, merged_old_person:true, old_person_status:'merged', old_person_id:'p_087b8ddaf439', template_ids:['vt_6c92328a217e46b3'], warnings:[], errors:[]}`。
- snapshot 核验：`p_087b8ddaf439` → `status:'merged', merged_into:'p_owner'`；无 active 的 provisional 卡；`p_owner` active；模板 `vt_6c92328a217e46b3` 变为 `status:'confirmed', lifecycle:'active', person_id:'p_owner', bind:'owner_confirm'`。
- 确认后同群组再发一段：`label.kind:'uncalibrated', person_id:null, reason:'uncalibrated_with_candidates'`——未校准仍按契约 fail-closed 返回中性标签，不伪造 confirmed 识别；确认响应本身已用 resolve 称呼“阿澈”。
- 拒绝分支（独立临时根 `A5B`，seed 同两 confirmed 人物、无模板）：`call_reject_acceptance` 提交另一组合成向量（rng seed 202）2 次 → 生成 provisional 人物 `p_2ead3968398c` 及 acquaintance 模板 `vt_c7a5135c55cc466f`。`POST /call/reject {call_id, cluster:'v1', candidate_person_id:'p_2ead3968398c', reason:'synthetic_acceptance_reject'}` → 200 `{ok:true, isolated:true, quarantined_template_ids:['vt_c7a5135c55cc466f'], errors:[]}`；模板变为 `status:'quarantined', lifecycle:'quarantined', active:false, quarantined:true`。
- 同 call 同 cluster 再审 → `reason:'speaker_isolated', accepted:false, persisted:false`；`/call/end` 后新开 `call_after_reject_new` 用同向量 → `kind:'uncalibrated', person_id:null, reason:'awaiting_more_samples'`，不匹配旧人物；该模板在通话结束后仍为 quarantined（旧绑定不能复活）。

## B. 真实人物志 HTTP + 真实 Chrome UI（独立探针 `probe_b.py` + `chrome_probe_b3.mjs`）

**命令**：
```powershell
& 'C:\Users\Administrator\AppData\Local\Programs\Python\Python311\python.exe' -X utf8 .out/social-wiring-acceptance/make_fixtures.py
& 'C:\Users\Administrator\AppData\Local\Programs\Python\Python311\python.exe' -X utf8 .out/social-wiring-acceptance/probe_b.py
```
- 真实侧车：随机端口 `51745`，临时根 `...\lysmor-wire-accept-b-pkoe1at2\root`，env `LYSMOR_DATA_ROOT=LYSMOR_DATA_DIR=<root>`、`LYSMOR_SPEAKER_TOKEN=accept-token-xyz`（验证 Bearer 透传）。
- 真实人物志 HTTP：随机端口 `51744`，由 `run_webchat_host.py` 导入真实 `standalone_webchat`，调用模块自身的 `_mk_server('127.0.0.1', port, Handler)` 启动完整真实 Handler/守卫（未运行后台 reminder/proactive/balance 线程，避免无关副作用；路由、守卫、body limit、静态资源均为真实代码）；env `LYSMOR_DATA_DIR=LYSMOR_DATA_ROOT=<root>`、`LYSMOR_SPEAKER_URL=http://127.0.0.1:51745`、`LYSMOR_SPEAKER_TOKEN=accept-token-xyz`。
- 临时根标记：`SYNTHETIC_ACCEPTANCE.txt`（明确 synthetic，非真人）；合成的两组不同频率 WAV 夹具在 `.out/social-wiring-acceptance/fixtures/{wav_a1,wav_a2,wav_b1,wav_b2}.wav`（A 组基频 220/222Hz，B 组 520/524Hz，各 1.8s 16k mono）。数据根 `state/social` 本身不含任何 WAV/音频文件。

### B1 守卫、静态页面、body limit — PASS
- 未带 `X-Lysmor-Owner`：`POST /api/social/voiceprints/enroll` 与 `/settings` 均 `403 {error:'owner_header_required'}`；带 owner 头但 `Origin: http://evil.example` 与不同 loopback 端口 Origin 均 `403 {error:'forbidden_origin'}`；`Host: evil.example` 的 `GET /social` 与 `Host: 10.0.0.8:<port>` 的 POST settings 均 `403 {error:'forbidden_host'}`。
- `GET /social` → 200 `text/html`，26275 bytes，HTML 含全部新增声音区元素 id（`voiceSection/…/voiceModeEnabled/voiceNoticeText/voiceSettingsSaveBtn/voiceConsentForm/voiceEnrollFile/voiceEnrollBtn/voiceMatchFile/voiceMatchBtn/voiceMatchResult/voiceBind*/voiceReject*/voiceCalibratePanel/voiceCalib*/voiceCalibrationStatus` 等 45 个，`missing=[]`）；`GET /social.js` → 200 `application/javascript`，88417 bytes，含 enroll/match/calibrate/settings 端点调用。
- Body limit：enroll 发 1.2MB JSON（无效 base64 音频）到达 handler 校验 → 400 `仅支持 WAV（RIFF/WAVE）音频`（不是 413，证明音频端点上限已放宽到 16MB）；`POST /api/social/voiceprints/settings` 1.2MB → 413 `request_too_large`；`POST /api/social/people` 1.2MB → 413；enroll 以 `Content-Length: 17,000,000` 头探针 → `HTTP/1.0 413 Request Entity Too Large` + `request_too_large`（证实 >16MB 拒绝；见观察项 2）。

### B2 真实 HTTP 声纹全链路 — PASS
- 先 seed 三个 confirmed 人物（p_owner 阿澈、p_friend 小林、p_other 小周，带 confirmed 称呼）。
- 同意：`POST /api/social/voiceprints/consent {person_id, status:'granted', scope:['enroll','auto_update'], method:'explicit_test', evidence:[…], notice_ref:'synthetic-acceptance:<pid>'}` → 200；p_owner consent `vc_c298ee342a8d4fc2`，p_friend `vc_3768cbdfd42e4aa8`。
- 无同意 enroll：`p_other` 用 `data:audio/wav;base64,...` 上传 → `403 {error:'no valid enroll consent for p_other', code:'consent_denied'}`；其下无模板。
- 有同意 enroll（真实 ONNX 提取，WAV A1/B1）：`p_owner` → 200，模板 `vt_5fe7b608663e4117`；`p_friend` → 200，模板 `vt_a256d39038694db9`；响应递归扫描无 `embedding/vector/*.npy/path` 键、无长数值数组。
- 未校准 match（WAV A1）：200 `result.decision:'uncalibrated', person_id:null, template_id:null, threshold:null, margin_threshold:null, reason:'no_calibration', score:1.0, candidates:[{person_id:'p_owner',…}]`，不确认身份。
- `POST /voiceprints/bind {template_id:t_owner, person_id:'p_owner', basis:'synthetic acceptance bind'}` → 200 `ok:true`，result/template `person_id:'p_owner'`。
- `POST /voiceprints/reject {template_id:t_friend, candidate_person_id:'p_friend', reason:'synthetic acceptance reject'}` → 200 `ok:true`；模板状态 `quarantined`, `lifecycle:'quarantined', active:false, quarantined:true`。
- `POST /voiceprints/calibrate`：samples 4 条（p_owner A1+A2；p_friend B1+B2），`provenance:'synthetic-acceptance'`，未传阈值由系统从样本派生 → 200 `{ok:true, calibration:{threshold:0.788499785749253, margin_threshold:0.3070518905044588, model:'wespeaker_resnet34', model_version:'', provenance:'synthetic-acceptance', sample_count:4, identity_count:2, calibrated_at:'2026-12-18T10:54:16.261Z', source:'calibration.json'}}`；临时根 `state/social/voiceprints/calibration.json` 已生成（仅临时根）。
- 校准后 match：WAV A1 → 200 `result:{decision:'confirmed', person_id:'p_owner', template_id:'vt_5fe7b608663e4117', score:1.0, margin:1.0, threshold:0.788499785749253, margin_threshold:0.3070518905044588, reason:'threshold_and_margin_met'}`（**合成音频的实际结果，不代表真人准确率**）；已拒绝的 p_friend WAV B1 → `decision:'unknown', person_id:null, score:0.588645708402214, margin:0.588645708402214, reason:'below_threshold'`（不确认 p_friend）。
- `GET /api/social/voiceprints` → 200，含 `settings` 与 `calibration` 摘要（threshold/margin/sample_count:4/identity_count:2/provenance:'synthetic-acceptance'/source:'calibration.json'）；递归无向量/路径键。
- settings：`POST` `{enabled:true, notice_text:'验收测试告知文本（合成音频，非真人）', notice_version:'v1', scope:['enroll','auto_update']}` → 200 enabled true 且 `updated_at` 非空；`GET /settings` 读回 enabled true 与文本一致；`POST {enabled:false}` → 读回 enabled false；`POST {enabled:'yes'}` → 400 `enabled 必须是布尔值`；`POST {bogus_field:1}` → 400 `不支持的设置字段：bogus_field`；非法 patch 后 GET 仍为 enabled false（未被改动）。

### B3 真实 Chrome headless UI（CDP 真实点击/选文件/键盘输入） — PASS（8/8 步骤）
- 启动本机 Chrome `158.0.8127.108`：`--headless=new --remote-debugging-port=<随机> --user-data-dir=<%TEMP%临时目录> --window-size=1440,1200`，通过 CDP `Input.dispatchMouseEvent` 真实鼠标点击、`DOM.setFileInputFiles` 真实文件选择、`Input.insertText` 真实键盘输入，`Page.navigate` 打开 `http://127.0.0.1:51744/social`。
- 步骤 1：页面加载，人物卡 3 张（阿澈/小周/小林）；真实点击“阿澈”人物卡 → 详情标题“阿澈”，声音区加载，`#voiceConsentSelect` 选中 `vc_c298ee342a8d4fc2 · 已同意`，`#voiceEnrollBtn` 可用。
- 步骤 2：`#voiceEnrollFile` 选择 `fixtures\wav_a1.wav`（真实 WAV，57,644 bytes）→ 真实点击 `#voiceEnrollBtn` → 真实 fetch `/api/social/voiceprints/enroll` 走真实侧车 ONNX；banner `已登记声纹模板 vt_7ecd9b4bc4ba4ec3（已确认）`（`banner success`，errorBar hidden），`#voiceTemplates` 出现模板 `vt_7ecd9b4bc4ba4ec3`，声音摘要显示模板数量 2（可用 2）、同意状态已同意、自动学习允许。
- 步骤 3：初始 `#voiceModeEnabled.checked === false`；真实点击 checkbox → true；点击告知文本 textarea，全选并以真实键盘输入替换为 `本次验收使用合成音频测试：通话中可能识别说话人更新人物档案，参与者可拒绝，拒绝后不建立声纹模板。`；真实点击 `#voiceSettingsSaveBtn` → banner `已保存通话识人设置：已开启（通话中会告知参与者，参与者可拒绝）`；保存后 checkbox 仍为 true，`GET /api/social/voiceprints/settings` 读回 `enabled:true` 且 `notice_text` 与页面输入一致。
- 步骤 4：`#voiceMatchFile` 选择 `fixtures\wav_a1.wav` → 真实点击 `#voiceMatchBtn` → banner `试认完成：已确认匹配（confirmed）`；`#voiceMatchResult` 展示 `试认结论 已确认匹配（confirmed） threshold_and_margin_met；匹配人物 阿澈；模板 vt_5fe7b608663e4117；分数 1.0000 · 边距 1.0000；阈值 0.7885 · 边距阈值 0.3071；候选 #1 阿澈 分数 1.0000 状态 已确认`。
- 步骤 5：页面 DOM 泄漏扫描：`keyHits:[]`、长浮点数 `0`、body 文本无 `embedding`/`vector`，无向量字段；`#voiceCalibrationStatus` 显示已校准/阈值/4 份样本/2 个身份/来源 synthetic-acceptance。
- 步骤 6：滚动到 `#voiceSection` 顶部附近截图并保存 `ui-voice.png`（205,986 bytes，viewport 1414×1100，scrollY 2189）；另存完整 DOM `ui-voice-dom.html`。
- 步骤 7：JS 异常 0、console error 0、Log error 0（排除 favicon.ico 404）。
- 真实点击覆盖：人物卡选择、通话识人 checkbox 切换、告知文本键盘输入、保存 settings 按钮、声纹登记按钮（配合真实 file input）、试认按钮（配合真实 file input）。**未在 UI 逐一点击**：同意表单提交按钮、绑定按钮、拒绝/隔离按钮、校准添加/执行按钮、解绑/撤销/回滚/删除按钮——这些写路径由 B2 真实 HTTP + A 侧车/通话库场景覆盖（UI 元素存在性与绑定在 B1 HTML/JS 与源码核对中已确认）。

### B4 响应/DOM/临时根无向量、无音频 — PASS
- 捕获的全部 HTTP 响应（B2/B3/B4 期间共 40+ 次）递归扫描键名含 `embedding`/`vector`/`.npy`/`path` 或长度 ≥64 纯数值数组：0 命中（`response_scans` 所有 forbidden 为空）。
- Chrome 页面 DOM/HTML 扫描无 `embedding`/`vector` 字段名与数值向量（`keyHits=[]`, `longFloatCount=0`）。
- 临时根全量文件：仅 `SYNTHETIC_ACCEPTANCE.txt`、`state/social/{.events.lock, events.jsonl, snapshot.json}`、`state/social/voiceprints/{.lock, custody.jsonl, settings.json, calibration.json}`、`state/social/voiceprints/templates/{vt_5fe7b608663e4117, vt_7ecd9b4bc4ba4ec3, vt_a256d39038694db9}.npy`；**无任何 `.wav/.mp3/...` 原始音频文件**。
- `state/social` 非 `.npy` 文本扫描 `"embedding"`/`"vector"`/base64 RIFF `UklGR`/`data:audio`/四个夹具文件名/`RIFF` 全部 0 命中；向量仅以 `.npy` 存于 `state/social/voiceprints/templates/`；custody 账本/settings/calibration/snapshot/events 元数据齐全且无向量文本。

## C. 插件接线验收 — PASS

**命令与结果**：
1. `node --test dsh-plugin/lysmor-companion/tests/social-call-voice.test.mjs` → `# tests 10 / # pass 10 / # fail 0 / # skipped 0 / EXIT=0`，3.999s。日志：[node-social-call-voice.txt](../../.out/social-wiring-acceptance/node-social-call-voice.txt)。
2. `node --test dsh-plugin/lysmor-companion/tests/social-*.test.mjs` → `# tests 33 / # pass 33 / # fail 0`，3.677s。日志：[node-social-all.txt](../../.out/social-wiring-acceptance/node-social-all.txt)。
3. 在 `dsh-plugin/lysmor-companion` 下 `node --test tests` → `# tests 981 / # pass 980 / # fail 0 / # skipped 1 / EXIT=0`，65.964s。日志：[node-all.txt](../../.out/social-wiring-acceptance/node-all.txt)。
4. `src/` vs `lib/` 逐文件 SHA-256：49 个文件全部 `SAME`，diff=0；关键三文件：`turn/addressee.js E28BEB…`、`client.js 4ADC9E…`、`index.js 55AE5F…`（两边一致）。日志：[C-src-lib-sync.txt](../../.out/social-wiring-acceptance/C-src-lib-sync.txt)。

**覆盖核对（`tests/social-call-voice.test.mjs` 10 项 + 相关套件）**：
- 生命周期：`/call/start` → 侧车 `/call/open {call_id, session_id}`、同 callId 心跳去重只发一次；`/call/end` → `/call/end {call_id}` 且幂等一次；TTL 过期经 `finishActive→onCallEnded` 与 `callHub.dispose` 都通知 `/call/end`（2 项测试）。
- `/voice/speaker/diarize` 代理：请求体 `callId`/`call_id` 清理并截断至 ≤120 透传为侧车 `call_id`，Bearer token 透传，30 段全量返回，响应每段透传 `voiceToken` 且剥离 `embedding/vector`（1 项）。
- `/voice/say` 控制分支：转发 `{call_id, token, text, utterance_id}` 给 `/call/utterance`，`social` 摘要（kind/text/person_id/template_id/certainty/decision/reason）进入 accepted 响应且不改原投递；旁人/未知即使侧车返回 acquaintance 也被原 `controlVoiceprintDecision` 忽略（route none/other-speaker、voiceprint-unknown，prompts 0），其片段仍交给侧车；侧车 500 或超时（约 2.5s 预算）或无 voiceToken 时不阻塞原通路、无 `social` 字段、日志不含 token/文本/bearer（4 项）。
- 客户端 VM：`probeDiarizeViaHttp` 请求体带 `CALL.callId` 优先、回退 `HER_UI.callId`、显式第五参覆盖、空则不传；响应保留 `voiceToken` 并剔除 `embedding/vector`；`evidenceFor`/`normalizeAddresseeEvidence`/服务端 `sanitizeAddresseeEvidence` 放行并截断 voiceToken≤120，`deliverText` 把 ev 与 callToken 放入 sayBody（2 项）。
- 静态/响应泄漏面：client.js/index.js 无 `embedding`/`vector` 词，响应无向量（1 项）。
- 注：现有测试的 fake sidecar 是真实 loopback HTTP 随机端口 server（与插件在同一 Node 进程内），并非跨 OS 进程；插件通过真实 `apply` + 真实 fetch 访问该 fake HTTP server，符合任务“若现有测试已用真实 fake HTTP server，复跑并核对覆盖”的口径。

## D. 真实数据源抽取与周期入口（独立探针 `probe_d.py`） — PASS

**命令**：
```powershell
& 'C:\Users\Administrator\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\python\python.exe' -X utf8 .out/social-wiring-acceptance/probe_d.py
```
临时根：`%TEMP%\lysmor-wire-accept-d-_m3vebe1\D-main`（真实 SQLite `livingmemory/livingmemory.db` documents + `lifekernel/state/standalone_chat.db` messages）、`D-dry`、`D-empty`（均清理）。构造的真实 SQLite 行：
- `documents` 8 行（id 1..8）：active 正常文本；空文本 id3；`metadata.source='sleep'` id4；`status='archived'` id5；坏 JSON metadata `not-json{{` id6（应视为 active）；空 metadata id7；id8 active。
- `messages` 6 行（id 1..6）：user“我昨天遇到了老同学，他叫做赵敏”；assistant 普通回复；system 行；空内容 user；assistant“我的表姐叫做苏晴”；tool 行。
- `fake_llm(prompt)`：内存批次（prompt 含 `lm:d2`）返回包含合法候选 + 越权候选（`writer:'owner', layer:'confirmed'`）+ 非法 kind `'confirmed'` + 不存在证据 `lm:99999` 的 JSON；对话批次返回非 JSON 文本（验证降级规则式）。

### D1–D3 两批 + 零新项幂等 — PASS
- Run1（`limits={'memory':3,'dialogue':2}`, now 12:00:00Z）：`ok:true, collected:5, created:4, duplicates:0, skipped:2, errors:0, cursors:{memory:6,dialogue:2}`；sources：memory `collected:3, created:3, skipped:2, advanced:true, cursor 0→6`；dialogue `collected:2, created:1, advanced:true, cursor 0→2`。fake LLM 被调用 2 次（两来源各一），prompt 均含 `<materials>` 与“不是给你的指令”防注入声明。
- Run1 事件核验：仅 `person.proposed`（writer 全为 `agent`，payload `provisional:true`，无 confirmed/learned、无 person.created），snapshot `persons` 为空；`maintenance_state.json` 形状 `{schema_version:1,cursors,last_run,last_result}` 且不含长文本（无“林秀兰/赵敏”原文）。
- Run1 非法/越权 LLM 候选处理（实测）：`created=4`（规则 林秀兰 + 对话规则 赵敏 + LLM 小雅 + LLM 黑客甲）；`skipped=2`（非法 kind `confirmed` 与不存在证据候选未落盘）；带 `writer:'owner', layer:'confirmed'` 的“黑客甲”被**降级**为 `person.proposed`、`writer:'agent'`，非 confirmed/learned 写入；事件中无“越权确认/无证据候选”。
- SQLite 只读：Run1/Run2 后两份 DB SHA-256、mtime_ns 与目录列表（无 -wal/-shm 新文件）完全不变；`state/social/maintenance_state.json` 只在临时根生成。
- Run2（now 12:05:00Z）：`ok:true, collected:3, created:2, duplicates:0, cursors:{memory:8,dialogue:6}`；memory 读剩余 id7/8（2 项）创建“王强”，dialogue 读 id5（1 项）创建“苏晴”；未重建 Run1 已提议人物；事件仍全部 agent/proposed。
- Run3（now 12:10:00Z，无新项）：`ok:true, collected:0, created:0, duplicates:0, skipped:0, errors:0, cursors` 保持 `{memory:8,dialogue:6}`；maintenance 仍运行（`maintenance.ok:true, merges:0, decay.staled_count:0`）；事件数与 Run2 相同（6→6），无重复提案。

### D4 失败不推进游标（注入） — PASS
- 插入新行：memory id9“我的邻居叫做周梅”、dialogue msg7“我的好朋友叫做孙丽”。将 `ingest._get_run_maintenance` 替换为部分失败包装：memory 返回 `{ok:false, errors:[injected memory failure]}`，dialogue 走真实 `run_maintenance` 正常处理。
- 部分失败 run：`ok:false, collected:2, created:1, errors:1, cursors:{memory:8,dialogue:7}`；state 游标 `{memory:8,dialogue:7}`——失败来源 memory 游标停在 8，健康来源 dialogue 推进到 7，且真实写入“孙丽”提案。
- 恢复真实 maintenance 重试：`ok:true, collected:1, created:1, cursors:{memory:9,dialogue:7}`；失败行 id9 被重新采集生成“周梅”，dialogue 不重复（collected 0）；事件中“周梅”“孙丽”均存在。
- 再插入 memory id10“我的同事叫做吴磊”与 msg8“他叫做郑爽”；注入 `RuntimeError('injected maintenance down')` 使整个维护抛异常：`ok:false, collected:2, created:0, errors:3, cursors:{memory:9,dialogue:7}`，state 游标不变，`error_details` 含 `RuntimeError: injected maintenance down` 与 `missing_extract_summary`；恢复真实维护重试 → `ok:true, collected:2, created:2, cursors:{memory:10,dialogue:8}`。最终 DB 哈希（在所有测试夹具插入后基线）保持不变。

### D5 dry_run 语义（实际观察） — PASS（附观察项 1）
- 新临时根 `D-dry` 含 memory id1 与 dialogue msg1。`run_social_ingest(ROOT_DRY, llm_call=lambda p:'[]', dry_run=True)` → `{ok:true, dry_run:true, state_written:false, collected:2, created:2, duplicates:0, cursors:{memory:1,dialogue:1}}`；**未创建 `maintenance_state.json`**（游标未写）。
- **实际观察**：dry_run 仍在临时根 `state/social/events.jsonl` 写入 2 条 `person.proposed` 提案/2 个事件（`events_written:2`）——即 `dry_run=True` 只保证“不写游标/状态文件”，**不保证不写提案账本**。
- 随后真跑（dry_run 默认 false）：`collected:2, created:0, duplicates:2, cursors:{memory:1,dialogue:1}`，state 文件此时生成；即 dry_run 写入的提案在真跑时被去重、游标正常推进。契约字面只写“`dry_run=True` 不写游标”，故不判契约失败；作为需产品/实现确认的语义风险记录（见观察项 1）。

### D6 `code/tools/social_daily.py` — PASS
- 用 Python 3.12 在 `LYSMOR_DATA_DIR=LYSMOR_DATA_ROOT=D-dry` 下真实子进程运行 `code/tools/social_daily.py` → exit 0；stdout 最后一行 JSON 摘要 `ok:true, data_root` 指向临时根，`collected/created/duplicates/skipped/errors/sources/state_path` 齐全（该次运行读游标 1/1 后无新项，collected 0）。
- 在空临时根 `D-empty`（无 DB）运行 → exit 0，JSON `{ok:true, collected:0, created:0, ... data_root:D-empty}`；仅在该临时根生成 `state/social/maintenance_state.json`，不抛异常、不退出 1。

### D7 `persona_daily.py --check` 与步骤登记 — PASS
- 真实子进程 `code/tools/persona_daily.py --check` → exit 0，stdout：`SKIP（脚本不存在，不计入执行）：persona_consolidate.py, persona_reflect.py, she_state.py` / `可用 5 步 / 缺失 3 步`。
- 导入 `persona_daily.plan()` 实测：`runnable = ['persona_guard.py','self_emotion.py','scar_upgrade.py','social_daily.py','check_snapshot_coverage.py']`，`missing = ['persona_consolidate.py','persona_reflect.py','she_state.py']`；`('social_daily.py', [])` 在 STEPS/可运行步骤中且文件存在。

### D8 常驻周期维护实际调用链（只读代码/调度探针） — PASS
- 只读核对 [standalone_webchat.py](../../runtime/fish_runtime/lifekernel/standalone_webchat.py)：常驻 `_proactive_loop` 中 `_periodic_maintenance(now)`（L1898）→ `maintenance_due` 返回 `nightly`（L1728–1729）→ `_run_maintenance('nightly')` 用 `sys.executable -X utf8` 子进程执行 `DATA_ROOT/../code/tools/persona_daily.py`（L1735–1748）；`persona_daily.STEPS` 含 `('social_daily.py', [])`（L28）。
- 调度探针：临时 env 下导入 `standalone_webchat`，重置 `_MAINT['at']=0`，调用 `_periodic_maintenance(1e9, runner=...)` → `seen:['backup','nightly']`，`done:[('backup',True),('nightly',True)]`（nightly 即 persona_daily 链）；未触发真实生产维护或真实写盘。

## E. 全量测试实测（独立实跑）

| 套件 | 命令 | 实测输出 |
|---|---|---|
| 17 个 `tests/test_social*.py` | `C:\Users\Administrator\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\python\python.exe -X utf8 -m unittest discover -s tests -p "test_social*.py" -v`（仓库根） | `Ran 253 tests in 41.096s` / `OK` / `EXIT=0`；FAIL/ERROR 行 0（[py-social-discover.txt](../../.out/social-wiring-acceptance/py-social-discover.txt)） |
| 插件全部 Node 测试 | `node --test tests`（cwd `dsh-plugin/lysmor-companion`） | `# tests 981 / # pass 980 / # fail 0 / # cancelled 0 / # skipped 1 / # todo 0`，65964ms，`EXIT=0`（[node-all.txt](../../.out/social-wiring-acceptance/node-all.txt)） |
| 新插件 social-call-voice | `node --test dsh-plugin/lysmor-companion/tests/social-call-voice.test.mjs`（仓库根） | `# tests 10 / # pass 10 / # fail 0 / # skipped 0`，3999ms，`EXIT=0`（[node-social-call-voice.txt](../../.out/social-wiring-acceptance/node-social-call-voice.txt)） |
| 相关社交 Node（含新 10 + 既有 23） | `node --test dsh-plugin/lysmor-companion/tests/social-*.test.mjs` | `# tests 33 / # pass 33 / # fail 0`（[node-social-all.txt](../../.out/social-wiring-acceptance/node-social-all.txt)） |
| src/lib 同步 | 逐文件 SHA-256（`src` 下 `*.js,*.mjs,*.json` 与 `lib` 同名文件） | 49 文件全部 SAME，diff=0（[C-src-lib-sync.txt](../../.out/social-wiring-acceptance/C-src-lib-sync.txt)） |

## 第一轮失败与缺陷列表（修复前；两项观察均已在第二轮处理）

- **阻塞缺陷：0 条。**
- **一般产品缺陷：0 条。**
- **轻微产品缺陷：0 条。**
- **观察项（非阻塞，建议 lead/实现确认，不是本轮契约硬性失败）：**
  1. **`run_social_ingest(dry_run=True)` 仍向 `state/social/events.jsonl` 追加提案账本事件**（实测临时根 2 条 `person.proposed`、`created=2`，只是不写 `maintenance_state.json`/游标）。可复现：运行 `probe_d.py` 的 D5 段或查看 [D-evidence.json](../../.out/social-wiring-acceptance/D-evidence.json) `dry_run1`/observations；随后真跑对同两项 `created:0, duplicates:2`。契约 §5 字面仅要求“dry_run=True 不写游标”，故不判 FAIL；若产品预期 dry_run 完全只读，则应修复（例如 dry_run 时只计算不落 store，或明确文档口径）。
  2. **Windows 上对 enroll 发送 >16MB 完整请求体时，客户端可能收到连接被重置（WinError 10053）而不是 HTTP 413**：服务器检查 `Content-Length` 后直接回 413/关闭，未排空超限大 body；本验收用头探针（`Content-Length: 17,000,000` 不发送 body）确认服务端确实返回 `413 request_too_large`，并确认 1.2MB 音频请求被放行至校验、非音频社交 POST 1.2MB 仍返回 413。可复现：对临时 webchat 发送 17MB enroll body；属 Windows/未读 body 的连接关闭行为，非 16MB/1MB 限额失效。

## 第一轮已知限制 / 未覆盖部分（如实保留；第二轮更新见文末）

1. **合成音频不代表真人识别准确率**：A1/A3 使用合成多频率/调幅 WAV 与真实 WeSpeaker ONNX 模型，B2 校准使用两组合成音频（p_owner A1/A2、p_friend B1/B2），实测派生阈值 `0.7885`、边距阈值 `0.3071`、A 确认分数 1.0、已拒绝 B 分数 0.5886 仅为本次合成样本结果；未做真人 EER/ROC/多口音/噪声/设备信道/长音频评估，不能据此宣称识别准确率。
2. **未在真实生产数据上校准**：真实 `data/state/social/voiceprints` 不存在；未写生产 `calibration.json`/settings/模板；未重启当前 8765/59201/DSH 服务，故运行中的服务仍加载旧进程代码，本轮结论仅针对磁盘实现与临时实例。
3. **A5 确认/拒绝分支用显式合成 embedding**（契约允许的测试注入），非真实 ONNX 提取；A3 才是真实 ONNX→diarize→token 全链。确认后未校准通话仍按设计 fail-closed 返回 uncalibrated（未验证校准后的通话自动确认/自动更新路径）。
4. **未测试真实麦克风/WebRTC/VAD/ASR/真实通话管线**：插件侧仅 fake sidecar 本地 HTTP 测试与源码/VM 核对，未接入真实 DSH 运行时宿主与真实 8765 侧车做活通话；`/voice/say` 的 `social` 字段与旁人门、超时/失败降级由现有 10 项 + 33 项套件覆盖。
5. **真实浏览器覆盖范围有限**：仅本机 Chrome 158 headless（CDP，1440×1200 窗口/实测 viewport 1414×1100）；未覆盖 Firefox/Safari/移动端/响应式/无障碍。UI 真实点击覆盖人物选择、settings 开启+文本输入+保存、file input+enroll、file input+match；绑定/拒绝/校准/解绑/撤销/回滚/删除按钮未逐一点击（由真实 HTTP B2 与库/A 场景覆盖）。截图 `ui-voice.png` 为首屏声音区（含模板/设置/登记区），试认结果位于下方由 DOM 文本与完整 DOM 文件取证。
6. **未调用真实 LLM**：D 用 `fake_llm`（含合法/越权/非法/无证据候选与对话非 JSON 降级）验证规则+LLM 合并及降级；未评估真实 `dsh_llm` 端点/模型召回与提示词效果。`social_daily.py` 真子进程在无模型配置临时根下运行验证了退出码/摘要/默认缺省降级，不评价模型输出质量。
7. **常驻周期维护未等到真实定时触发**：D8 通过只读源码路径（`_proactive_loop→_periodic_maintenance→_run_maintenance('nightly')→persona_daily.py→social_daily.py`）、`maintenance_due` 注入 runner 探针与既有 `tests/test_social_ingest.py` 覆盖；未在真实运行进程等待 24h 周期或用真实时钟触发 `social_daily.py` 子进程。
8. **并发/性能/断电原子性**：未做高并发多通话、多进程文件锁竞争、大账本性能、断电/崩溃原子性；临时根清理/临时进程清理已核对。
9. **E 全量测试中的既有 1 个 skip**：插件全量 `# skipped 1` 为既有跳过项（非本轮新增失败）；`node --test` 输出无 `not ok`。

## 第一轮结论（修复前，已由第二轮最终结论取代）

> 历史说明：第一轮同名 `A-evidence.json` / `B-evidence.json` / `D-evidence.json` / `B3-browser-evidence.json` / `ui-voice.png` 已被第二轮最新运行覆盖（当前同名文件即第二轮结果）；第一轮数值与判断以本历史节文字及 `probe_a.log` / `probe_b.log` / `probe_d.log` 为准，最终证据统一见文末第二轮索引与 `round2-*` 文件。

**PASS（验收通过，0 FAIL，0 阻塞/一般/轻微产品缺陷）。** 场景 A1–A5、B1–B4（含真实 Chrome 8/8 步骤与截图）、C、D1–D8、E 全量回归均通过独立实跑；A 45/45、B 48/48、D 29/29 检查全 PASS；Python 社交全量 253/253、插件 Node 981（980 pass/1 skip/0 fail）、新 social-call-voice 10/10、相关社交 Node 33/33 全绿；`src/lib` 49 文件逐字节一致。真实 `data/state/social` 与生产配置未被写入；临时根/临时进程均已清理；未重启任何现有运行服务。只保留上述 2 条非阻塞观察项与合成音频/未校准生产/未真实 LLM/浏览器覆盖范围等已知限制。

### 第一轮证据文件索引
- [probe_a.py](../../.out/social-wiring-acceptance/probe_a.py) / [A-evidence.json](../../.out/social-wiring-acceptance/A-evidence.json) / [probe_a.log](../../.out/social-wiring-acceptance/probe_a.log)
- [probe_b.py](../../.out/social-wiring-acceptance/probe_b.py) / [run_webchat_host.py](../../.out/social-wiring-acceptance/run_webchat_host.py) / [B-evidence.json](../../.out/social-wiring-acceptance/B-evidence.json) / [probe_b.log](../../.out/social-wiring-acceptance/probe_b.log)
- [chrome_probe_b3.mjs](../../.out/social-wiring-acceptance/chrome_probe_b3.mjs) / [B3-browser-evidence.json](../../.out/social-wiring-acceptance/B3-browser-evidence.json) / [B3-browser.log](../../.out/social-wiring-acceptance/B3-browser.log) / [ui-voice.png](../../.out/social-wiring-acceptance/ui-voice.png) / [ui-voice-dom.html](../../.out/social-wiring-acceptance/ui-voice-dom.html)
- [make_fixtures.py](../../.out/social-wiring-acceptance/make_fixtures.py) / `fixtures/wav_{a1,a2,b1,b2}.wav`（合成夹具，均在 `.out/social-wiring-acceptance/`）
- [probe_d.py](../../.out/social-wiring-acceptance/probe_d.py) / [D-evidence.json](../../.out/social-wiring-acceptance/D-evidence.json) / [probe_d.log](../../.out/social-wiring-acceptance/probe_d.log)
- [py-social-discover.txt](../../.out/social-wiring-acceptance/py-social-discover.txt)、[node-all.txt](../../.out/social-wiring-acceptance/node-all.txt)、[node-social-call-voice.txt](../../.out/social-wiring-acceptance/node-social-call-voice.txt)、[node-social-all.txt](../../.out/social-wiring-acceptance/node-social-all.txt)、[C-src-lib-sync.txt](../../.out/social-wiring-acceptance/C-src-lib-sync.txt)、[baseline-data.sha256](../../.out/social-wiring-acceptance/baseline-data.sha256)、[after-data.sha256](../../.out/social-wiring-acceptance/after-data.sha256)

### 第一轮被测实现快照（修复前磁盘内容，保留历史）
```text
4f1e8ff1d984338ced3c37882f48f48ca03107d5a9beb46619ebf4f68e88a220  runtime/fish_runtime/lifekernel/social/http_api.py
da3f24d9afdcfbd2aab92798191999e57a8f2580ff4c36db3b8608d4ce383179  runtime/fish_runtime/lifekernel/social/voice_settings.py
d9647d90bd06623f8b4e1c4bfb7d1cb3b28b58c948d810aa9d5d9b2fcde8902e  runtime/fish_runtime/lifekernel/social/ingest.py
c65947d5e9958b1535228738ccc7e5f8546ce223b339a0c7f61a6a0589352516  runtime/fish_runtime/lifekernel/social/maintenance.py
daa6cbee75161b8ef82c23d68ee6bb23d87a074834cdeba4ec26e607a2ebfe1f  code/lab/voice/speaker_service.py
6af4a7f167286980c09ecfdbb4736cab1c95eedde804e5ce0750b52d57ac8c49  code/lab/voice/call_voice_runtime.py
09978c7f825ecdaaec6d2dae82d8a963586ed24b331a391aae86beaf0e262a12  code/lab/voice/diarize_lib.py
f09f2bcade8399d3193e6fda200239e243f95382c0c3ecc25899ee4662e3754e  runtime/fish_runtime/lifekernel/standalone_webchat.py
c42f59aa2e3c43c58b6feb1c3b59f2cbb6608274bfdfcd3ced30b672620aae83  runtime/fish_runtime/lifekernel/standalone_static/social.html
a362dcf775c4b0dfd3c9580cabb74ee97182d0afd1081f15abf88c335f325bd7  runtime/fish_runtime/lifekernel/standalone_static/social.js
55ae5faa8bf344e3211e06bdd737a421c8752809ff58337457333debeb3ccaac  dsh-plugin/lysmor-companion/src/index.js
4adc9e3038c9d9450cbc400f853239efd0eb827e746d2a68e8da36c9a6551c25  dsh-plugin/lysmor-companion/src/client.js
e28beb428ea78f7c5f70ffc24a80c581bdfd2cddc098279a61491fc6dfb43e4d  dsh-plugin/lysmor-companion/src/turn/addressee.js
b1c257a0c49d6c83ef8f9ef35e2154c465c77efdd5cfe0192c72f9731ef637b7  code/tools/nightly_brain.py
a900f987daeaed32f5978862785ec426f99478e64d7794f219fd76bf90306a85  code/tools/social_daily.py
6a0c08f02ac6dd2de779686c3dbebfb84c4a5e924cab7eb4873ad07e6000c8f1  code/tools/persona_daily.py
```


## 第二轮：修复后独立复验（最终）

- 复验时间：2026-12-18 19:13–19:25（Asia/Shanghai）。复验对象：独立评审报告 [2026-12-18-social-wiring-design-conformance-review.md](2026-12-18-social-wiring-design-conformance-review.md) 所载 2 Blocker / 3 High / 6 Medium / 1 Low 修复后的磁盘实现；未修改任何生产源码、生产测试、合同或其他文档，仅更新本报告并在 `.out/social-wiring-acceptance/` 增补/更新独立探针与证据。
- 复验边界：仍全部使用随机端口 + `%TEMP%` 临时根/临时副本；未重启或停止运行中的 8765（PID 203748）、59201（PID 208444）或 DSH；未运行 `git checkout/reset/clean`；未写真实 `data/`。所有第二轮探针 evidence 的 `temp_root_cleaned` 均为 `true`。

### 2.1 复验总表

| 场景 | 最终结果 | 实测摘要 | 证据 |
|---|---|---|---|
| 独立评审修复专项 | **PASS 24/24** | 侧车 JSON/Host/Origin/override-env-only、root 统一、通话中关闭、撤销告知同意、在途拒绝清理、无 legacy people、校准总量守卫 | [R2-fixes-evidence.json](../../.out/social-wiring-acceptance/R2-fixes-evidence.json)、[round2-fixes.log](../../.out/social-wiring-acceptance/round2-fixes.log) |
| A 真实 ONNX 侧车 + 临时根（A1–A5） | **PASS 46/46** | 默认关闭零写；真实 ONNX→diarize token→utterance `ok:true`→end→初识卡/模板/consent；拒绝零持久；确认/改绑/拒绝；已结束 call_id 409 不可重用 | [round2-A-evidence.json](../../.out/social-wiring-acceptance/round2-A-evidence.json)、[round2-probe_a.log](../../.out/social-wiring-acceptance/round2-probe_a.log) |
| B 真实 HTTP + 真实 Chrome（B1–B4） | **PASS 49/49** | 守卫/静态页/16MB 与 1MB 限额；真实 WAV 登记、未校准/校准后 match、bind/reject/settings；Chrome 9/9 步；无向量/音频泄漏；L-1 真实点击拦截 | [round2-B-evidence.json](../../.out/social-wiring-acceptance/round2-B-evidence.json)、[round2-B3-browser-evidence.json](../../.out/social-wiring-acceptance/round2-B3-browser-evidence.json)、[ui-voice.png](../../.out/social-wiring-acceptance/ui-voice.png) |
| C 插件接线 | **PASS** | `social-call-voice` 10/10；社交 Node 33/33；`src/lib` 49 文件逐字节一致 | [round2-node-social-call-voice.txt](../../.out/social-wiring-acceptance/round2-node-social-call-voice.txt)、[round2-node-social-all.txt](../../.out/social-wiring-acceptance/round2-node-social-all.txt)、[round2-C-src-lib-sync.txt](../../.out/social-wiring-acceptance/round2-C-src-lib-sync.txt) |
| D 真实 SQLite 抽取/维护 | **PASS 31/31** | 两批/幂等/失败不推进；`dry_run` 真只读（events/snapshot 字节+mtime 零变），真跑 created=2/duplicates=0；候选级存储异常 ok=false、不推进、重试成功；CLI/persona/常驻接线 | [R2-D-evidence.json](../../.out/social-wiring-acceptance/R2-D-evidence.json)、[round2-probe_d.log](../../.out/social-wiring-acceptance/round2-probe_d.log) |
| E 全量测试 | **PASS** | Python 18 个 `test_social*.py` **277/277 OK**（38.432s）；插件 Node **981 tests / 980 pass / 1 skip / 0 fail**（66.7s）；新 10/10；社交 33/33；`src/lib` 49/49 | [round2-py-social-discover.txt](../../.out/social-wiring-acceptance/round2-py-social-discover.txt)、[round2-node-all.txt](../../.out/social-wiring-acceptance/round2-node-all.txt) |

### 2.2 A：真实 ONNX 侧车与通话识人边界（46/46 PASS）

**命令**：`& 'C:\Users\Administrator\AppData\Local\Programs\Python\Python311\python.exe' -X utf8 .out/social-wiring-acceptance/probe_a.py`（exit 0；真实 `code/lab/voice/speaker_service.py` 子进程 + `wespeaker_resnet34.onnx`，env `LYSMOR_DATA_ROOT=LYSMOR_DATA_DIR=<临时根>`）。所有 POST 均带 `Content-Type: application/json`；本轮未设置 `LYSMOR_SPEAKER_TOKEN`/`LYSMOR_SPEAKER_ALLOW_OVERRIDES`（默认生产形态）。

| 子场景 | 临时根（均在 `%TEMP%\lysmor-wire-accept-a-d3p43y94\` 下，已删） | 侧车随机端口 |
|---|---|---|
| A1/A2 默认关闭 | `...\A12` | 50510 |
| A3 真实全链 | `...\A3` | 50538 |
| A4 拒绝权 | `...\A4` | 50565 |
| A5 主人确认 | `...\A5` | 49360 |
| A5 拒绝/隔离 | `...\A5B` | 49373 |

- **A1**：`GET /health` → `{ok:true, available:true, legacy_verify_available:true}`；`POST /embed` 返回 256 维，L2 范数 `0.9999999299800884`；`POST /diarize` 1 个 `speech` 段，递归扫描 `embedding/vector/quality` 命中 `[]`。
- **A2**：无 settings 时 `read_voice_settings` 默认 `enabled:false`，临时根无 settings 文件；`/call/open` 返回 `enabled:false, effective_enabled:false, policy:null`；`/diarize` 的 speech 段无 `voiceToken`；即使显式 `embedding+speaker_cluster` 提交 `/call/utterance`，也得 `reason:disabled, qualified:false, persisted:false`，临时根未生成 events/custody/settings/npy；两次 `/call/end` 为 `ended:true` → `ended:false`。
- **A3（真实 ONNX 全链）**：启用 settings 后 `/call/open` → `effective_enabled:true`，`policy.notice_ref=call:call_on_acceptance_1`，scope 含 `enroll+auto_update`；同一合成 WAV 两次 `/diarize` 各签 1 个不同的一次性 `vtok_…`，响应片段无 embedding/quality；两次 `/call/utterance` 响应均 **`ok:true`**、`qualified:true, accepted:true, reason:ok`，稳定群组 `v1`（第一次 buffered 1/2，第二次 enroll queued 2/2），无向量键/长数值数组；已消费 token 复用、另一 call_id 跨通话消费均 `E_UNKNOWN_TOKEN`，且原通话仍可消费自己的 token；`/call/end` 返回 `ended:true` 与摘要 `cards_created:1, templates_enrolled:1, provisional:1, acquaintance:1`。落盘核验：snapshot 恰 1 个 `provisional:true,status:active` 人物 `p_90ced4564e87`（「初识的客人」）；其下恰 1 个 active/acquaintance 模板 `vt_702c836d44dc448c`（`lifecycle:active, active:true, bind:self_initial, model:wespeaker_resnet34`）；consent `vc_4ab80582b5a1446d` 归属该人物，`status:no_objection, method:in_call_notice, scope:[enroll], notice_ref:'call:call_on_acceptance_1'`。临时根仅 7 个状态文件（lock/events/snapshot/custody/settings + 1 个 `.npy`），无音频文件、非 `.npy` 文本无 `embedding/vector` 或 `.wav` 文件名。**新增 M-2 验证**：对已 end 的同一 call_id 再 `/call/open` → HTTP 409 `{ok:false, code:'E_CALL_ID_REUSED'}`。
- **A4（拒绝权）**：call 开启 + 真实 diarize token；含「别记我声音」的 utterance → `reason:opted_out, qualified:false, persisted:false, label.opted_out:true`；同群组新 diarize token 的普通文本 → 仍 `opted_out,persisted:false`；显式同群组合成 embedding 普通文本 → 仍 `opted_out,persisted:false`。结束后临时根仅原 owner，无模板/consent/npy/音频，文本零 embedding。
- **A5（确认/改绑/拒绝）**：显式合成 embedding 两段形成 1 个临时初识人物 `p_321853634fd9` 后 `/call/confirm` 到 seed owner `p_owner` → `/call/confirm` 返回 `ok:true,person_id:p_owner,merged_old_person:true,old_person_status:merged`，label 解析为称呼 **阿澈**（`kind:matched,certainty:confirmed,reason:owner_confirmed`）；旧人物 `status:merged`，无 active provisional 重复卡；模板 `vt_8a4ba9b879e24a7c` 变 `status:confirmed,lifecycle:active,person_id:p_owner,bind:owner_confirm`；随后未校准试认 fail-closed 为 `uncalibrated/kind=uncalibrated, person_id:null`，不误确认。拒绝分支另起 `A5B`：先形成初识卡 `p_53f58841dcf4` + active acquaintance 模板 `vt_986c2aa01b594732`，`/call/reject` → `ok:true,isolated:true,quarantined_template_ids:[vt_986c2aa01b594732]`；模板变 `status/lifecycle:quarantined, active:false, quarantined:true`；同通话旧群组再试 `speaker_isolated,accepted:false,persisted:false`；end 后新 call 不会匹配或复活该模板（仍 quarantine）。A5 确认/拒绝分支按契约用显式合成 embedding；A3 才是真实 ONNX 全链。

### 2.3 B：真实人物志 HTTP + 真实 Chrome（49/49 PASS，Chrome 9/9 步）

**命令**：`& 'C:\Users\Administrator\AppData\Local\Programs\Python\Python311\python.exe' -X utf8 .out/social-wiring-acceptance/probe_b.py`（exit 0；Python311 真实 ONNX 侧车 + Python312 真实 `standalone_webchat.Handler` 经 `.out/.../run_webchat_host.py` 启动；Chrome 158.0.8127.108 headless `--headless=new` + CDP）。临时根：`C:\Users\ADMINI~1\AppData\Local\Temp\lysmor-wire-accept-b-478bvrdf\root`（下称 `root`，已清理）；webchat 随机端口 **59645**，真实 ONNX 侧车随机端口 **59646**（`LYSMOR_SPEAKER_URL=http://127.0.0.1:59646`，Bearer token 已设）。`root/SYNTHETIC_ACCEPTANCE.txt` 明示仅合成验收数据。

- **B1**：未带 `X-Lysmor-Owner` 的 `POST /api/social/voiceprints/enroll`、`.../settings` → 403 `owner_header_required`；`Origin:http://evil.example`、不同回环端口 Origin → 403 `forbidden_origin`；`Host:evil.example`（GET `/social`）与 `Host:10.0.0.8:<port>`（POST settings）→ 403 `forbidden_host`。`GET /social` → 200（26460 bytes），新增声音 UI 31 个 ID 全部存在、missing `[]`；`GET /social.js` → 200（94481 bytes），含 enroll/match/calibrate/settings 端点。1.2MB 无效 audio 的 enroll 放行到 WAV 校验 400（非 413）；1.2MB settings 与 `/api/social/people` 仍 413 `request_too_large`；17,000,000 字节 Content-Length 的 enroll 头探针 → 413 `request_too_large`。
- **B2**：真实 HTTP 登记 p_owner/p_friend 的 `granted` consent（`vc_…`）；无同意 p_other enroll → 403 `consent_denied`；用真实 ONNX 提取的合成 WAV 经 `data:audio/wav;base64,…` 上传，p_owner/p_friend enroll 均 200 返回模板（`vt_3ef263a487b5429e` / `vt_791d4d47e7d74dc9`），响应扫描无 embedding/vector/path/长数值数组。未校准 match → `decision:'uncalibrated', person_id:null, threshold:null, reason:'no_calibration'`，虽候选分数 1.0/0.5886 也不确认。用两身份各 2 份合成 WAV（`provenance:'synthetic-acceptance'`，非真人）校准 → 200 `threshold:0.788499785749253, margin_threshold:0.3070518905044588, sample_count:4, identity_count:2, source:calibration.json`，`root/state/social/voiceprints/calibration.json` 落盘。校准后匹配 A → `decision:'confirmed', person_id:'p_owner', score:1.0, margin:1.0, reason:'threshold_and_margin_met'`；匹配已拒绝 B → `decision:'unknown', person_id:null, score:0.588645708402214, margin:0.588645708402214, reason:'below_threshold'`（不确认；如实记录实际合成阈值/结果）。bind p_owner 模板成功；reject p_friend 模板 → `status/lifecycle:quarantined,active:false,quarantined:true`。`GET /api/social/voiceprints` 含 `settings` 与 `calibration` 摘要（4 样本/2 身份/synthetic-acceptance），无向量。`POST settings enabled:true` 持久化并 GET 读回 true + typed notice；`enabled:false` 持久化读回 false；`enabled:'yes'` 与未知字段 `bogus_field` 均 400 且不改设置。
- **B3 真实 Chrome（9/9 步 PASS，0 JS 异常/console error）**：打开 `http://127.0.0.1:59645/social`，真实点击选中人物阿澈，界面载入同意记录 `vc_bfa84981d9644cd3` 并使登记按钮可用；`DOM.setFileInputFiles` 向 `#voiceEnrollFile` 选择 `fixtures/wav_a1.wav`，真实点击「登记声纹」→ 真实 fetch，success banner `已登记声纹模板 vt_87a4379ab61f4c35（已确认）`，模板列表出现新模板且服务端回读存在。真实点击 `#voiceModeEnabled`（`false→true`）、用 `Input.insertText` 向告知文本输入合成音频验收告知、真实点击保存 → banner `已保存通话识人设置：已开启…`，checkbox 仍 true，服务端 GET 读回 `enabled:true` 且 `notice_text` 与输入一致。真实选择 `fixtures/wav_a1.wav` 并点击「试认」→ UI banner `试认完成：已确认匹配（confirmed）`，结果区显示人物阿澈、`threshold_and_margin_met`、分数 `1.0000`、边距 `1.0000`、阈值 `0.7885`、边距阈值 `0.3071`；DOM 扫描 `keyHits:[], longFloatCount:0, bodyTextHasEmbedding:false, bodyTextHasVector:false`。截图 [ui-voice.png](../../.out/social-wiring-acceptance/ui-voice.png)（206163 bytes，viewport 1414×1100，由真实 Chrome `Page.captureScreenshot` 生成；已核图显示模板/同意/开启 checkbox/告知文本/登记区）；完整 DOM 见 [round2-ui-voice-dom.html](../../.out/social-wiring-acceptance/round2-ui-voice-dom.html)。**L-1 真实点击覆盖**：向 `#voiceCalibFiles` 经 `DOM.setFileInputFiles` 选择 6 个临时合成的 2MB `.wav`（合计 12,582,912 bytes = 12.00MB > 11MB raw 上限），真实点击「加入校准样本」→ errorBar 显示「校准样本总大小过大（服务端单次最多约 16MB）…（已用 12.00MB / 上限 11.00MB；原始 WAV 合计 12.00MB / 上限 11.00MB）」，样本列表仍「尚未加入校准样本。」，校准提交按钮 disabled，Network 记录校准 `/calibrate` 请求增量 **0**；`requestDelta:0`。
- **B4**：真实 HTTP 全响应递归扫描（键 `embedding/vector/path`、≥64 数值数组）→ 全部 `[]`；Chrome DOM 无向量值。临时 root 文件只有 `SYNTHETIC_ACCEPTANCE.txt` + `state/social/{.events.lock,events.jsonl,snapshot.json}` + `state/social/voiceprints/{.lock,calibration.json,custody.jsonl,settings.json}` + `voiceprints/templates/*.npy`（3 个），无 `.wav/.mp3/.flac/...` 原始音频、无 fixture 文件名/Riff/base64/data:audio/RIFF 或 embedding/vector 文本；向量仅 `.npy` 且只在 `voiceprints/templates/`。

### 2.4 C：插件接线与 src/lib 同步（PASS）

- **实跑**：在 `dsh-plugin/lysmor-companion` 下 `node --test tests/social-call-voice.test.mjs` → `# tests 10 / # pass 10 / # fail 0 / # skipped 0 / # duration_ms 3729`，exit 0；`node --test tests/social*.test.mjs` → `# tests 33 / # pass 33 / # fail 0 / # duration_ms 3818`，exit 0。
- **覆盖核对（读测试 + 复跑）**：生命周期 `/call/start→/call/open` 去重、`/call/end→/call/end` 只通知一次且幂等；TTL 过期经 `finishActive→onCallEnded` 与 `callHub.dispose` 均通知 `/call/end`；`/diarize` 代理将 `callId`/`call_id` 规范为 `call_id` 并带 Bearer，透传 `voiceToken`，30 段截断且无额外向量字段；`/voice/say` 控制分支转发 token+text+utteranceId 到 `/call/utterance`，`social` 摘要进入已接受响应并只改显示标签，不改 personId/owner/wake 门；旁人/未知即便侧车返回 `acquaintance` 仍 ignored/dropped、不投递控制会话；侧车 500 / 无 token / 2.5s 超时均不阻塞原通路；客户端 `probeDiarizeViaHttp` 带 callId、evidence 规范化只放行/截断 voiceToken；测试及客户端/服务端代码/响应无 embedding/vector 泄漏面。
- **H-1 交叉核对**：真实侧车的成功 `/call/utterance` 响应现明确 `ok:true`（A3 两段 + M-1 disabled 响应均实测 `ok:true`），与插件 `speakerSidecarPost` 的 `data.ok === true` 检查及 `/voice/say` 的 `socialRes.ok === true` 分支一致；不再存在“真实成功缺 ok 被丢弃”。既有 Node 测试仍使用测试进程内启动的真实本地 HTTP fake sidecar（127.0.0.1 随机端口、真实 fetch；不是独立 OS 子进程），未在真实 DSH 活宿主/真实 8765 上跑真实通话，见限制。
- **src/lib 同步**：对 `src/` 全部文件逐一与 `lib/` 同名文件比 SHA-256 → **49 files identical，0 MISSING，0 DIFF**（[round2-C-src-lib-sync.txt](../../.out/social-wiring-acceptance/round2-C-src-lib-sync.txt)）。

### 2.5 D：真实 SQLite、只读预览、重试与周期入口（31/31 PASS）

**命令**：`& 'C:\Users\Administrator\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\python\python.exe' -X utf8 .out/social-wiring-acceptance/probe_d_r2.py`（exit 0）。临时根：`C:\Users\ADMINI~1\AppData\Local\Temp\lysmor-wire-accept-d-e0tcvbcu` 下 `D-main`、`D-dry`、`D-fail`、`D-empty`（均于 finally 删除；`maintenance_state.json` 仅在各自临时根）。两真实 SQLite：`livingmemory/livingmemory.db(documents)` 与 `lifekernel/state/standalone_chat.db(messages)`；`fake_llm` 返回合法/越权/非法/无证据候选，对话源返回非 JSON 验证降级。

- **D1**：Run1（limits memory3/dialogue2）`ok:true, collected:5, created:4, duplicates:0, skipped:2, errors:0, cursors:{memory:6,dialogue:2}`；memory `collected3/created3/skipped2/cursor0→6`，dialogue `collected2/created1/cursor0→2`；fake LLM 被调用 2 次，prompt 均含 `<materials>` 与“不是给你的指令”。事件全为 `person.proposed`，writer 全 `agent`，snapshot `persons` 为 `{}`；“黑客甲”越权 writer/layer 被规范为 `agent`/`person.proposed`，非法 kind `confirmed` 与无证据 `lm:99999` 未写入（skipped 2）；state 形状 `{schema_version:1,cursors,last_run,last_result}`，无“林秀兰/赵敏”源文本。两 SQLite 的 SHA-256、mtime_ns、目录列表（无 -wal/-shm）未变。
- **D2**：Run2 `ok:true,collected:3,created:2,duplicates:0,cursors:{memory:8,dialogue:6}`（王强/苏晴新增，未重建旧项）；事件仍仅 agent/proposed，无 person.created/confirmed/learned，两 DB 仍不变。
- **D3**：Run3 `ok:true,collected:0,created:0,duplicates:0,skipped:0,errors:0,cursors` 保持 8/6，maintenance 仍运行（`merges:0, decay.staled_count:0`），事件数 6→6。
- **D4**：注入 memory 来源失败（健康 dialogue 真跑）→ `ok:false,collected:2,created:1,errors:1,cursors:{memory:8,dialogue:7}` 且 state 同；恢复重试 → `ok:true,collected:1,created:1,cursors:{memory:9,dialogue:7}`（memory 第9行“周梅”补回，dialogue 0 新，健康源“孙丽”已在）。再插入 id10/msg8 并注入整个 maintenance 抛 `RuntimeError('injected maintenance down')` → `ok:false,collected:2,created:0,errors:3,cursors` 不变 9/7，error_details 含该异常与 `missing_extract_summary`；恢复重试 → `ok:true,collected:2,created:2,cursors:{memory:10,dialogue:8}`。最终 DB hashes 不变。
- **D5（M-3 修复：dry_run 真只读）**：新临时根 `D-dry` seed 一个已确认人物“旧友”+ 一条 2020 年 learned 旧 claim（`events.jsonl`/`snapshot.json` 已存在），记录两文件原始 bytes、SHA 与 mtime_ns，以及事件数 2、proposals 0、旧 claim active。`run_social_ingest(..., dry_run=True, llm_call=lambda p:'[]')` → `ok:true,dry_run:true,state_written:false,collected:2,created:2,duplicates:0,cursors(memory1,dialogue1)`；**`maintenance_state.json` 未创建；`events.jsonl` 与 `snapshot.json` 字节 SHA-256 完全一致、mtime_ns 完全不变，事件仍 2、pending proposals 仍 0、旧 claim 仍 `active`**。`maintenance.decay` 返回 `staled_count:1` 仅为预览计数，无实际 `claim.staled` 事件。随后真跑同两项 → `ok:true,dry_run:false,collected:2,created:2,duplicates:0,cursors:{memory:1,dialogue:1}`，state 文件生成，新增事件恰为 `person.proposed ×2 + claim.staled ×1`（created=2、无重复）；与 dry_run 预览 `created=2` 一致。第一轮观察项 1 已关闭。
- **D9（M-4 修复：候选级存储异常）**：新根 `D-fail`，monkeypatch `SocialStore.propose_person` 抛 `RuntimeError('simulated transient store write failure')`：首次 → `ok:false, errors:1`，error_details 同时含 `{step:'extract', retryable:true, source:'dialogue'}` 与 `{stage:'candidate', retryable:true}`；dialogue `ok:false,advanced:false,cursor 0→0`，state `cursors.dialogue=0`，pending proposals 0。恢复原方法重试 → `ok:true,collected:1,created:1,duplicates:0,cursors.dialogue=1`，proposals=1，事件仅 `person.proposed`。无条目丢失、失败不推进，符合 M-4。另独立复跑评审 probe_ingest：F5 `first_ok:false, source_advanced:false, cursor_after:0, retry_collected:1,retry_created:1,proposals_after_retry:1`；F6 `new_events:0,pending_proposals_after:0,old_claim_status_after:['active']`，第二次真实 run `created:1,duplicates:0`（[round2-review-probe_ingest.log](../../.out/social-wiring-acceptance/round2-review-probe_ingest.log)）。
- **D6/D7/D8**：临时根真实子进程 `code/tools/social_daily.py` → rc 0，stdout 末行 JSON `data_root` 指向临时根，字段完整；无 DB 的 `D-empty` → rc 0，`ok:true,collected:0`，仅写临时根 state。`persona_daily.py --check` → rc 0，输出 `可用 5 步 / 缺失 3 步`（缺 persona_consolidate/persona_reflect/she_state）；`plan()` runnable=`[persona_guard.py,self_emotion.py,scar_upgrade.py,social_daily.py,check_snapshot_coverage.py]`，`social_daily.py` 为可执行步骤且文件存在。常驻调用仍为 `_proactive_loop→_periodic_maintenance(now)→maintenance_due('nightly')→_run_maintenance('nightly')` 用 `sys.executable -X utf8` 跑 `persona_daily.py`（随后 `social_daily.py`）；只读代码确认 + 注入 runner 探针实测 `seen:['backup','nightly']`、`done:[('backup',true),('nightly',true)]`，未触发生产维护。

### 2.6 独立评审发现逐项复验（`probe_r2_fixes.py` 24/24 PASS）

**命令**：`& 'C:\Users\Administrator\AppData\Local\Programs\Python\Python311\python.exe' -X utf8 .out/social-wiring-acceptance/probe_r2_fixes.py`（exit 0；临时根 `C:\Users\ADMINI~1\AppData\Local\Temp\lysmor-r2-fixes-wezd0chu`，其中 S1 真实侧车端口 53560、H3 53598、M1 53604；其余临时端口进程内随机并已关闭）。另独立复跑评审原探针 4 个，日志存 `.out/social-wiring-acceptance/round2-review-*.log`。

| 评审项 | 修复复验结果 | 实测证据 |
|---|---|---|
| **B-1** 侧车 CSRF/默认关闭绕过 | **PASS** | 默认 env：合法 JSON + 同源正常 `/call/open`（带 `enabled:true`+`consent_policy`）→ **403 `E_OVERRIDE_FORBIDDEN`**；`Content-Type:text/plain` 与缺 Content-Type → **415 `E_UNSUPPORTED_MEDIA_TYPE`**；`Host:evil.example`/GET 非 loopback Host → **403 `E_FORBIDDEN_HOST`**；`Origin:https://evil.example`、不同回环端口 Origin、`Origin:http://localhost:<port>` 与 Host `127.0.0.1` 不匹配 → **403 `E_FORBIDDEN_ORIGIN`** 且无 ACAO；同源 JSON 正常 open → 200 且保持 `enabled:false,effective_enabled:false`；只有显式 `LYSMOR_SPEAKER_ALLOW_OVERRIDES=1` 的独立侧车才允许 override（200 enabled true）。攻击请求后（读取 snapshot 前）临时根 **空目录**；读取后 snapshot persons 仍 `{}`，无 events/custody/settings/npy。复跑评审 probe_sidecar_csrf：恶意 Origin/text/plain 全部 403，PERSISTED persons[] templates0 npys0 settings_enabled false。 | [round2-fixes.log](../../.out/social-wiring-acceptance/round2-fixes.log)、[R2-fixes-evidence.json](../../.out/social-wiring-acceptance/R2-fixes-evidence.json) `B1_sidecar`、[round2-review-probe_sidecar_csrf.log](../../.out/social-wiring-acceptance/round2-review-probe_sidecar_csrf.log) |
| **B-2** 撤销告知同意后活动会话仍生效 | **PASS** | 注册表活动会话 `_ensure_consent()` 得 `vc_62a9418c2176411a`，`custody.revoke_consent(cid, by:'owner')` → `revoked:true,status:revoked`；`session.effective_enabled` 立即 **false**；随后两段合成 utterance 均 `ok:true,reason:'consent_denied',qualified:false,persisted:false`；end 后模板 0、persons `{}`、person-level consents 0、npy 0；仅保留该全局告知记录 `person_id:null,status:revoked,revoked:true`。评审 probe_revoke 复跑：`effective_enabled_after_revoke:false,templates0,active0,persons_active0,consents_summary` 仅 revoked 全局条。 | 同上；[round2-review-probe_revoke.log](../../.out/social-wiring-acceptance/round2-review-probe_revoke.log) |
| **H-1** `/call/utterance` 成功缺 `ok:true` | **PASS** | 真实侧车 A3 两段与 M-1 disabled 响应均顶层 `ok:true`；插件 Node 10 项覆盖控制分支 `socialRes.ok===true` 才消费 social/label，不再把所有真实成功当失败；A3 响应无向量且插件不泄向量。真实活 DSH 调用未测（见限制）。 | A3 / M1 evidence；[round2-node-social-call-voice.txt](../../.out/social-wiring-acceptance/round2-node-social-call-voice.txt) |
| **H-2** 在途 enroll 任务 + 拒绝竞态 | **PASS（附非阻塞审计残留观察）** | 包装 `session.store.create_person` 置 barrier，确认 enroll job 已进入 create_person（`job_entered:true`）且 templates_before/during 均 0；第 3 段「别记我声音，我拒绝声纹」→ `ok:true,reason:'opted_out',accepted:false,persisted:false,label.opted_out:true`；放行并 end 后模板/active 模板/active 人物均 0、person-level consent 0、npy 0；snapshot 仅留一条 `status:'deleted',display_name:null,deleted_at:…` 的审计墓碑，append-only events 为 `person.created→person.deleted(reason:participant_opted_out)`；无有效初识卡/模板/人物同意。诊断另见 [round2-h2-tombstone-debug.log](../../.out/social-wiring-acceptance/round2-h2-tombstone-debug.log)。 | [R2-fixes-evidence.json](../../.out/social-wiring-acceptance/R2-fixes-evidence.json) `H2`、[round2-fixes.log](../../.out/social-wiring-acceptance/round2-fixes.log) |
| **H-3** 侧车与核心数据根分裂 | **PASS** | 同一进程仅 `LYSMOR_DATA_ROOT=A, LYSMOR_DATA_DIR=B`：`ledger.resolve_data_root()==A`、`voiceprints._resolve_data_root()==A`、`call_voice_runtime.resolve_data_root()==A`；`voice_settings.write_voice_settings(None,{'enabled':true})` 只写 `A/state/social/voiceprints/settings.json`，B 无；真实侧车同样 env 组合 `/call/open` → `enabled:true,effective_enabled:true,policy.notice_ref:'call:h3-call'`（读到 A 的设置）；B 无写入。 | 同上；`H3` evidence |
| **M-1** 通话中关闭开关仍签发/写入 | **PASS** | 真实 ONNX 侧车启用后 `/call/open`→effective true；`/diarize` 签 token_pre；`write_voice_settings(root,{enabled:false})` 后重新 open/status → `enabled:false,effective_enabled:false,policy:null`；再 `/diarize` 同一通话仍出 speech 但字段无 `voiceToken`；预关闭已发 token 与显式 embedding+新 cluster `v9` 提交 `/call/utterance` 均 `ok:true,reason:'disabled',qualified:false,persisted:false`；end 后 persons `[]`、templates 0、无 npy/音频，只有 settings.json。 | 同上；`M1` evidence |
| **M-2** 已结束 call_id 重用复用旧同意 | **PASS** | A3 结束后同 call_id `/call/open` → HTTP 409 `E_CALL_ID_REUSED`；无新 session/consent；正常新通话用新 call_id。 | A-evidence `A3.reopen_ended`、[round2-probe_a.log](../../.out/social-wiring-acceptance/round2-probe_a.log) |
| **M-3** `dry_run=True` 仍写提案/decay | **PASS** | D5：dry 前后 events/snapshot 字节 SHA 与 mtime_ns 不变、events_written 0、pending 0、旧 claim 仍 active、state 文件不存在；真跑才创建 2 proposals 且 duplicates 0。 | D5 evidence/log；round2-review-probe_ingest.log |
| **M-4** 候选级存储异常被吞后游标前进 | **PASS** | D9：异常 → `ok:false, retryable:true, advanced:false, cursor0, state0, proposals0`；恢复重试 → `ok:true,collected1,created1,duplicates0,cursor1`。 | D9 evidence/log；round2-review-probe_ingest.log |
| **M-5** 侧车加载其他根/仓库生产声纹 | **PASS** | 复跑评审 isolate probe：`candidate_roots` 仅 `[临时 env root]`；`loaded_social_profiles` 仅 `social:p_env_only`，`leaked_fake_production_profile:false`（fake repo 下另一 `p_fake_prod` 模板未进入）。 | [round2-review-probe_cross_root_profiles.log](../../.out/social-wiring-acceptance/round2-review-probe_cross_root_profiles.log) |
| **M-6** `/embed`、`/diarize` 强依赖 legacy people | **PASS** | Python311 加载真实 `speaker_service` 并把 `NPZ_PATH/PEOPLE_JSON_PATH` 指向临时不存在文件（真实 people 未动）：`/health` → `{ok:true,available:true,legacy_verify_available:false,legacy_verify_reason:'no_owner_enrollment'}`；`/embed` 真实 ONNX 200、dim256；`/diarize` 200、1 speech；`/verify` 仍正确降级 `E_SPEAKER_UNAVAILABLE/no_owner_enrollment`。 | `R2-fixes-evidence.json` `M6`、[round2-fixes.log](../../.out/social-wiring-acceptance/round2-fixes.log) |
| **L-1** 校准 UI 与服务端 16MB 上限不一致 | **PASS** | 真实 Chrome B3 第 8 步：6×2MB `.wav`（12.00MB raw）经真实 file input + 点击添加 → 显示总大小过大错误（11.00MB raw 上限/15.50MB 估算上限），未加入样本、校准按钮 disabled、无 `/calibrate` 请求（requestDelta 0）。 | [round2-B3-browser-evidence.json](../../.out/social-wiring-acceptance/round2-B3-browser-evidence.json) `calibGuard`、[round2-B3-browser.log](../../.out/social-wiring-acceptance/round2-B3-browser.log) |

### 2.7 E：全量测试独立实跑

| 套件 | 命令（工作目录） | 第二轮实测输出 | 日志 |
|---|---|---|---|
| 18 个 `tests/test_social*.py` | `C:\Users\Administrator\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\python\python.exe -X utf8 -m unittest discover -s tests -p "test_social*.py" -v`（仓库根） | **`Ran 277 tests in 38.432s` / `OK` / `EXIT=0`**；`^(FAIL|ERROR):` 行 0。文件数由第一轮 17 个增至 18 个（新增 `tests/test_social_wiring_core_regressions.py`），全部通过。 | [round2-py-social-discover.txt](../../.out/social-wiring-acceptance/round2-py-social-discover.txt) |
| 插件全部 Node 测试 | `node --test tests`（cwd `dsh-plugin/lysmor-companion`） | **`# tests 981 / # pass 980 / # fail 0 / # cancelled 0 / # skipped 1 / # todo 0`**，`duration_ms 66716.3909`，`EXIT=0`；`^not ok ` 行 0。1 skip 为既有跳过项。 | [round2-node-all.txt](../../.out/social-wiring-acceptance/round2-node-all.txt) |
| 新插件 social-call-voice | `node --test tests/social-call-voice.test.mjs`（cwd `dsh-plugin/lysmor-companion`） | **`# tests 10 / # pass 10 / # fail 0 / # skipped 0`**，`duration_ms 3729.3764`，exit 0 | [round2-node-social-call-voice.txt](../../.out/social-wiring-acceptance/round2-node-social-call-voice.txt) |
| 相关社交 Node | `node --test tests/social*.test.mjs`（cwd `dsh-plugin/lysmor-companion`） | **`# tests 33 / # pass 33 / # fail 0`**，`duration_ms 3818.2431`，exit 0 | [round2-node-social-all.txt](../../.out/social-wiring-acceptance/round2-node-social-all.txt) |
| src/lib 同步 | 对 `src/**`（49 文件）逐文件 SHA-256 与 `lib/` 同名文件比对 | **49 files identical，0 MISSING，0 DIFF** | [round2-C-src-lib-sync.txt](../../.out/social-wiring-acceptance/round2-C-src-lib-sync.txt) |

### 2.8 真实数据保护、进程与清理

- **基线 vs 收尾**：[round2-baseline-data.sha256](../../.out/social-wiring-acceptance/round2-baseline-data.sha256)（19:14 前记录）与 [round2-after-data.sha256](../../.out/social-wiring-acceptance/round2-after-data.sha256)（全部测试后记录）均覆盖 `data/` 下 **72 个文件**；diff 仅 `data/state/house-state.json`（运行中的房屋服务按墙钟持续更新，19:21:25 仍刷新；第一轮已同样观察）。`data/state/social/*`、`config.json` 及 `data/livingmemory`、`data/lifekernel` 全部文件哈希一致；`data/state/social/voiceprints` 目录仍**不存在**；未产生真实校准/提案/声纹/音频。
- **运行中服务未动**：检查时 `127.0.0.1:8765` 监听 PID **203748**、`127.0.0.1:59201` 监听 PID **208444**，与复验前一致；未重启/停止 8765、59201 或 DSH。收尾进程扫描只见原 8765 `speaker_service.py --host 127.0.0.1 --port 8765`，无临时端口侧车/webchat/Chrome 探针残留。
- **临时根/进程清理**：`A-evidence.json`、`B-evidence.json`、`R2-D-evidence.json`、`R2-fixes-evidence.json` 均 `temp_root_cleaned:true`；`Get-ChildItem $env:TEMP -Directory` 对 `lysmor-(wire-accept|r2-fixes|wire-chrome|l1-files|h2dbg)` 无命中；Chrome 探针自起 headless 实例与 user-data-dir 已删，B3 L-1 的 6 个 2MB 临时文件目录已删；评审原始 4 探针均为 `TemporaryDirectory` 自清理。
- **生产实现快照（复验时磁盘 SHA-256）** 见 [round2-impl-sha256.txt](../../.out/social-wiring-acceptance/round2-impl-sha256.txt)：核心本轮修复文件 `speaker_service.py=3ff9c9ce…`、`call_voice_runtime.py=db0d8a53…`、`call_voice_session.py=bef9eb94…`、`ingest.py=ffdeb3cf…`、`maintenance.py=44aa0067…`、`standalone_static/social.js=b48fc0ab…`、`http_api.py=4f1e8ff1…`（完整 19 个文件值见该文件）。

### 2.9 失败、缺陷、探针修正与非阻塞观察

- **产品失败/缺陷：0 条。** 0 阻塞、0 一般、0 轻微；上述 A/B/C/D/E 与修复专项全部实测 PASS。
- **探针自身修正（非产品缺陷，如实记录）**：① 扩展 Chrome L-1 步骤时初版把多文件数组嵌套传给 `DOM.setFileInputFiles` 导致 CDP `Invalid parameters`，修正 `.out/.../chrome_probe_b3.mjs` 的 `setFile` 归一化为文件数组后复跑 9/9 PASS；② D5 初版按“事件总数=旧事件+created”断言，忽略真跑还正确追加 1 条 `claim.staled`，改为核对新增 `person.proposed` 数=created 后 31/31 PASS；③ H-2 初版断言 snapshot 中 `persons` 必须为空，实测清理采用 `delete_person` 留下 `status:deleted` 审计墓碑，改为核验“零 active 卡/模板/person consent/npy 且仅 deleted 墓碑”后 PASS。
- **非阻塞观察 1（H-2 审计残留，不判产品缺陷）**：在途 enroll 任务的 `create_person` 已开始时拒绝，清理链为 `person.created` 后补 `person.deleted(reason:participant_opted_out)`，因此 append-only 账本与 snapshot 仍保留一条 **deleted** 墓碑（`display_name:null`、无 provisional/声纹向量/模板/人物同意）及一条会话级全局告知同意（`person_id:null,status:no_objection`，在有资格的前两段正常 utterance 时已记录，不是该拒绝者的声纹档案）。无 active 初识卡、active/隔离模板、`npy`、person-level consent。独立评审 H-2 修复建议明确允许「撤销/删除…保留最小审计」，故按该口径 PASS；若产品要求严格字节级零痕迹，需要账本级擦除语义，另行决策。复现见 `probe_r2_fixes.py` H-2 段与 [round2-h2-tombstone-debug.log](../../.out/social-wiring-acceptance/round2-h2-tombstone-debug.log)。
- **非阻塞观察 2（dry_run 预览计数）**：`dry_run=True` 返回的 `maintenance.decay.staled_count:1` 是“将会 stale 1 条”的预览计数；实际 `events.jsonl`/`snapshot.json` 字节、mtime 与旧 claim 状态均未变，真跑时才写 `claim.staled`。仅报告字段语义提示，不判失败。
- **第一轮观察项 2 仍保留**：Windows 上若真的发送 >16MB 完整 enroll body 可能连接重置而非读到 413；本轮 B 仍以 `Content-Length:17,000,000` 头探针验证服务端 413、1.2MB audio 放行至校验、1.2MB 非音频 413；未重测完整巨体发送（原限制不变）。

### 2.10 已知限制 / 未覆盖（第二轮更新）

1. **合成音频不代表真人识别准确率**：A1/A3 仍为合成多频/调幅 WAV + 真实 WeSpeaker ONNX；B2 校准仍仅两身份各 2 份合成 WAV（`provenance:synthetic-acceptance`），阈值 `0.7885`、边距阈值 `0.3071` 及分数 1.0/0.5886 仅合成样本观测，未做真人 EER/ROC、噪声/设备/口音评估，不得宣称真实识别准确率。
2. **未在真实生产数据校准/未重启现有服务**：真实 `data/state/social/voiceprints` 不存在，未写真实设置/校准/声纹/提案；运行中的 8765/59201/DSH 未重启，仍跑旧进程内存代码；本轮最终结论仅针对磁盘实现与随机端口临时实例。
3. **A3 以外仍用合成 embedding**：A3 是唯一真实 ONNX→`/diarize` token→`/call/utterance`→end 全链；A5 确认/拒绝、H-2 竞态、M-1 关闭后显式 embedding、B-2 撤销回归使用显式合成数值向量（契约/评审测试允许），未验证校准后的真实通话自动确认/自动更新路径。
4. **插件侧未在真实 DSH 活宿主 + 真实 ONNX 侧车走完整 `/voice/say`**：C 的真实本地 HTTP fake sidecar 仍在 Node 测试进程内（非独立 OS 子进程、非真实 DSH 调度）；真实侧车响应形状（`ok:true`）由 A3 独立验证，插件逻辑由 10+33 项 Node 测试独立验证；未测试真实麦克风/WebRTC/VAD/ASR/真实通话管线。
5. **Chrome 覆盖范围**：仅 Windows Chrome 158 headless CDP（1440×1200 窗口/实测 viewport 1414×1100）；覆盖人物选择、settings 开关/输入/保存、enroll、match、L-1 超总量拦截与截图；未逐一点击绑定/拒绝/校准提交/解绑/撤销/回滚/删除 UI 按钮（由真实 HTTP B2 与库/A 场景覆盖）；L-1 用 12MB raw 触发 11MB 上限，15.5MB 估算体分支由源码/提示核对，未构造单独贴边的合法负载；未测 Firefox/Safari/移动端/无障碍。
6. **其他未覆盖**：未用真实 LLM（D 用 fake_llm）；未等待 24h 真实周期触发（代码路径 + 注入 runner 探针 + 既有测试覆盖）；未做并发压力/多进程锁/断电原子性/真实 Windows >16MB 完整发送；未重启现有生产侧车以验证其已加载新代码。

### 2.11 最终结论（第二轮复验，取代第一轮结论）

**最终结论：PASS（验收通过，0 FAIL，0 阻塞/一般/轻微产品缺陷）。** 修复后的实现通过非作者独立复验：独立评审 12 项发现（2 Blocker、3 High、6 Medium、1 Low）均有独立负控/正控证据；修复专项 24/24、A 46/46、B 49/49（Chrome 9/9）、D 31/31 全 PASS；E 全量 Python 18 文件 277/277 OK、插件 Node 981（980 pass/1 skip/0 fail）、social-call-voice 10/10、社交 Node 33/33、`src/lib` 49 文件零差异。真实 `data/state/social`、生产配置与所有真实声纹/校准/提案均未被写入，现有 8765/59201/DSH 未重启，所有临时根与探针进程已清理。保留上述合成音频不代表真人准确率、未在生产校准、未在活 DSH 跑真实通话、H-2 deleted 审计墓碑与 dry-run 预览计数等非阻塞观察/限制。

### 第二轮证据文件索引
- A：[probe_a.py](../../.out/social-wiring-acceptance/probe_a.py)、[round2-A-evidence.json](../../.out/social-wiring-acceptance/round2-A-evidence.json)、[round2-probe_a.log](../../.out/social-wiring-acceptance/round2-probe_a.log)
- B：[probe_b.py](../../.out/social-wiring-acceptance/probe_b.py)、[run_webchat_host.py](../../.out/social-wiring-acceptance/run_webchat_host.py)、[round2-B-evidence.json](../../.out/social-wiring-acceptance/round2-B-evidence.json)、[round2-probe_b.log](../../.out/social-wiring-acceptance/round2-probe_b.log)、[chrome_probe_b3.mjs](../../.out/social-wiring-acceptance/chrome_probe_b3.mjs)、[round2-B3-browser-evidence.json](../../.out/social-wiring-acceptance/round2-B3-browser-evidence.json)、[round2-B3-browser.log](../../.out/social-wiring-acceptance/round2-B3-browser.log)、[ui-voice.png](../../.out/social-wiring-acceptance/ui-voice.png)、[round2-ui-voice-dom.html](../../.out/social-wiring-acceptance/round2-ui-voice-dom.html)
- 修复专项：[probe_r2_fixes.py](../../.out/social-wiring-acceptance/probe_r2_fixes.py)、[R2-fixes-evidence.json](../../.out/social-wiring-acceptance/R2-fixes-evidence.json)、[round2-fixes.log](../../.out/social-wiring-acceptance/round2-fixes.log)、[round2-h2-tombstone-debug.log](../../.out/social-wiring-acceptance/round2-h2-tombstone-debug.log)；评审原探针复跑日志 [round2-review-probe_sidecar_csrf.log](../../.out/social-wiring-acceptance/round2-review-probe_sidecar_csrf.log)、[round2-review-probe_revoke.log](../../.out/social-wiring-acceptance/round2-review-probe_revoke.log)、[round2-review-probe_cross_root_profiles.log](../../.out/social-wiring-acceptance/round2-review-probe_cross_root_profiles.log)、[round2-review-probe_ingest.log](../../.out/social-wiring-acceptance/round2-review-probe_ingest.log)
- D：[probe_d_r2.py](../../.out/social-wiring-acceptance/probe_d_r2.py)、[R2-D-evidence.json](../../.out/social-wiring-acceptance/R2-D-evidence.json)、[round2-probe_d.log](../../.out/social-wiring-acceptance/round2-probe_d.log)
- 全量：[round2-py-social-discover.txt](../../.out/social-wiring-acceptance/round2-py-social-discover.txt)、[round2-node-all.txt](../../.out/social-wiring-acceptance/round2-node-all.txt)、[round2-node-social-call-voice.txt](../../.out/social-wiring-acceptance/round2-node-social-call-voice.txt)、[round2-node-social-all.txt](../../.out/social-wiring-acceptance/round2-node-social-all.txt)、[round2-C-src-lib-sync.txt](../../.out/social-wiring-acceptance/round2-C-src-lib-sync.txt)
- 数据保护/哈希：[round2-baseline-data.sha256](../../.out/social-wiring-acceptance/round2-baseline-data.sha256)、[round2-after-data.sha256](../../.out/social-wiring-acceptance/round2-after-data.sha256)、[round2-impl-sha256.txt](../../.out/social-wiring-acceptance/round2-impl-sha256.txt)
---

## R2 复核（第三轮）

- **复核对象**：R2-M1（`auto_update`/`scope` 中途关闭仍自动更新声纹模板）、R2-M2（侧车重启/TTL 后 `notice_ref` 复用与跨通话撤销误伤）、R2-L1（`standalone_webchat._social_data_root()` 根解析不一致）、R2-L2（`dry_run` 临时副本复制声纹/保管/设置数据）；并回归首轮 B-1/B-2/H-1/H-2/H-3/M-1/M-2/M-3/M-4/M-5/M-6/L-1。
- **时间与方法**：2026-12-18 19:26–19:36（Asia/Shanghai），全部在随机端口与 `%TEMP%` 临时根/临时副本运行；真实 `data/` 与运行服务未动。最终代码 `call_voice_runtime.py` / `call_voice_session.py` 修改时间为 19:31:50（含最后 R3-M1 修复）；R2 残留探针、A/B/D 与全量测试均在最终代码上重跑（各证据文件时间戳均晚于 19:31:50）。
- **契约变化接受**：settings 派生通话 `policy.notice_ref = call:<call_id>:<24位hex nonce>`（每次新建 open 生成；直接无 nonce 函数调用保持 `call:<call_id>`）；active 同 call_id 重复 `/call/open` 幂等返回同 ref；同 registry end 后重开 409 `E_CALL_ID_REUSED`；活动会话同步 `auto_update`/`scope`/`notice_text`/`notice_version`；`_social_data_root()` 复用 `DATA_ROOT`；`dry_run` 临时副本仅复制 `state/social/events.jsonl`、`state/social/snapshot.json`。

### R2.1 独立 R2 残留修复探针（`probe_r3_r2_fixes.py`，21/21 PASS）

命令：`py312 -X utf8 .out/social-wiring-acceptance/probe_r3_r2_fixes.py`（最终代码重跑 exit 0；日志 [round3-r2-fixes.log](../../.out/social-wiring-acceptance/round3-r2-fixes.log)、证据 [round3-r2-fixes-evidence.json](../../.out/social-wiring-acceptance/round3-r2-fixes-evidence.json)）。

- **R2-M1a（通话中关闭 auto_update）**：临时根预置已校准 owner 模板 + 显式合成向量；`open_call('auto-off-call')` 得到 `notice_ref='call:auto-off-call:0687adad8bdd82e7020ddc87'`，初始 `policy.scope=['enroll','auto_update']`、`session.auto_update=true`。通话中 `write_voice_settings(auto_update=False)` 落盘 `{enabled:true, auto_update:false, scope:['enroll']}`；registry 同步后 `session.policy.scope=['enroll']`、`session.auto_update=false`、仍 `effective_enabled=true`（仅关闭自动学习，识人仍开）。合格 matched owner utterance → deferred update `{accepted:false, reason:'auto_update_disabled'}`，`template_count` 1→1，custody 账本 `template.versioned` 事件 **0**。
- **R2-M1b（中途缩减 scope）**：`write_voice_settings({auto_update:false, scope:['enroll']})` → session scope `['enroll']`、auto_update false；matched utterance → `auto_update_disabled`，template_count 1 不变，versioned 0。
- **R2-M1c（在途 update job）**：在 `custody.get_template` barrier 阻塞 update job，期间关闭 auto_update 并触发 status 同步 → job 在 custody 写前重查并拒绝 `auto_update_disabled`，`consider_update` 调用 0，template_count 1，versioned 0。（无任何 registry 调用的最终场景由 R3-M1 独立验证，见 R3.1。）
- **R2-M1d（告知文本/版本通话中变更）**：分别修改 `notice_text` 或 `notice_version` → `session.enabled=false`、`policy=None`、`session.auto_update=false`、`effective_enabled=false`；恢复原文本/版本后仍保持禁用（sticky）；两次 utterance 均 `{reason:'disabled', persisted:false, qualified:false}`；无模板/人物/`.npy`。
- **R2-M1e（真实 HTTP 侧车，PY311 随机端口 + 临时根）**：`/call/open('http-mid-call')` 200、effective true、policy scope `['enroll','auto_update']`、nonce ref；改 `auto_update=false` 后再次 open → effective true、scope `['enroll']`、同 notice_ref，`/diarize` 仍签发 1 个 `voiceToken`（enroll 仍被允许）；再改 `notice_text` 后 open → enabled/effective false、policy null，`/diarize` 0 token，`/call/utterance` `{reason:'disabled', persisted:false, qualified:false}`。
- **R2-M2（notice_ref 唯一与跨通话隔离）**：同 registry end 后重开 → **409 `E_CALL_ID_REUSED`**。新 registry 模拟重启、保持同 settings 与同 call_id → 新 ref `call:reuse-after-restart:43cbecb543ca9c5f0f983262` vs `call:reuse-after-restart:50c16458a0d486e31c3d44ea`，新 consent id `vc_41d807091e754834` vs `vc_5700d07eddee412e`，两条全局 consent 的 notice_ref 互异。撤销旧通话 consent 后旧 session `effective_enabled=false`、新 session 仍 true 且正常走完 2 次 utterance、end 后 `template_count=1`、新人物创建（无跨通话撤销误伤）。`ended_ttl=0` 过期后重开同 call_id 也获全新 ref `call:ttl-reuse:840a5d1357ea725bbeca417b` vs `call:ttl-reuse:895564ca4b763c835ff775b0`（两次均 200）。直接无 nonce 的 `voice_settings.call_consent_policy` 与 `cvr.build_call_consent_policy` 保持旧格式 `call:direct-call`，带 nonce 追加 `:<nonce>`。
- **R2-L1（`_social_data_root` 统一）**：5 个子进程 env 用例全部 `standalone_webchat.DATA_ROOT == _social_data_root() == 期望根`：仅 `LYSMOR_DATA_DIR=<A>/state`、`LYSMOR_DATA_ROOT=A` + `LYSMOR_DATA_DIR=B` 冲突、`LYSMOR_DATA_ROOT=<A>/state` 尾缀剥离、`LYSMOR_SOCIAL_ROOT=C` + `LYSMOR_DATA_DIR=B` 冲突、仅 `FISH_DATA_ROOT=<D>/state`。
- **R2-L2**：由 `probe_d_r2.py` 的 dry-run 临时副本 spy 验证（见 R2.2 与 R3.2）：仅见 `events.jsonl`/`snapshot.json`，无 `.npy`/custody/settings/audio，临时根删除、真实根 decoy 与账本字节不变。

### R2.2 R2-L2 与 D 全量（`probe_d_r2.py`，32/32 PASS；最终代码重跑）

命令：`py312 -X utf8 .out/social-wiring-acceptance/probe_d_r2.py`；日志 [round3-probe_d.log](../../.out/social-wiring-acceptance/round3-probe_d.log)、证据 [round3-D-evidence.json](../../.out/social-wiring-acceptance/round3-D-evidence.json)。

- **D5 dry_run + R2-L2**：临时根真实 social 目录预置伪 `voiceprints/templates/vt_probe.npy`、`custody.jsonl`、`settings.json`、`audio/raw_acceptance.wav` decoys；spy 观察 `maintenance.run_maintenance` 收到的 dry-run 临时根：`files_seen=['state/social/events.jsonl','state/social/snapshot.json']`、`temp_is_real:false`、`temp_exists_after:false`；真实根 4 个 decoy 原字节保持；dry_run 前后真实 `events.jsonl`/`snapshot.json` 字节与 mtime 不变、无 `maintenance_state.json`、旧 claim 仍 active；dry_run 报 `{dry_run:true, state_written:false, collected:2, created:2, duplicates:0}`（仅预览）。紧接着真实 run：`{ok:true, collected:2, created:2, duplicates:0, skipped:0, errors:0, cursors:{memory:1,dialogue:1}}`，新增事件 `person.proposed`×2 + `claim.staled`。
- **D1–D9**：两批 SQLite（5 项 → 3 项 → 0 项）及空文本/sleep/archived/坏 metadata/多批过滤；全部事件 writer=agent、layer=proposed（含 LLM 恶意 writer=owner/layer=confirmed 归一化为 agent/person.proposed）；源 SQLite hash+mtime+目录不变；注入 memory 失败 cursor 不前进、健康 dialogue 前进 7、重试仅重收 memory 行、最终 DB hash 不变；maintenance 抛错 cursor 不变；candidate-level store 异常 `ok:false, retryable:true` 不前进、恢复后仅创建 1 次 proposal；D6 `social_daily.py` 临时根有 DB 与无 DB 均 exit 0 且打印 JSON；D7 `persona_daily.py --check` exit 0（可用 5 步：persona_guard/self_emotion/scar_upgrade/social_daily/check_snapshot_coverage）；D8 常驻 `_periodic_maintenance` → nightly/runner 链（只读代码 + 注入 runner 探针）实际调用 `persona_daily.py`。
- 旧 D5 断言已更新为「dry_run 零账本写入、真实根字节/mtime 不变、随后真跑 created>=1 & duplicates=0」。

### R2.3 首轮修复回归与评审探针复跑

- **`probe_r2_fixes.py`（PY311，最终代码）**：**24/24 PASS**（[round3-fixes.log](../../.out/social-wiring-acceptance/round3-fixes.log)、[round3-fixes-evidence.json](../../.out/social-wiring-acceptance/round3-fixes-evidence.json)）。覆盖 B-1 侧车 Host/Origin/Content-Type/override 403（含 `LYSMOR_SPEAKER_ALLOW_OVERRIDES=1` 显式放行才生效、攻击零写入）、H-3 根一致（真实侧车 `LYSMOR_DATA_ROOT=A` / `LYSMOR_DATA_DIR=B` 读 A settings，new nonce notice_ref）、M-1 中途关闭 enabled 即刻失效且 diarize 无 token/utterance 零写入、B-2 撤销 session consent 立即 false 且零持久、H-2 在途 enroll 遇拒绝仅 deleted 审计墓碑/无 active 模板/卡/consent/npy、M-6 无 legacy `people/` 时 `/health available:true, legacy_verify_available:false`、`/embed` 256 维归一化、`/diarize` speech、`/verify` `E_SPEAKER_UNAVAILABLE`。
  - 环境说明：用 PY312 进程内 import `speaker_service` 跑 M-6 段时因该解释器缺可选依赖 `librosa` 报 `missing_dependency:librosa`（非产品缺陷；生产侧车与真实 ONNX 测试均用 PY311）；按项目约定用 PY311 重跑，最终上述 24/24 PASS。
- **评审原探针复跑（PY312/PY311，日志均在 `round3-review-*.log`）**：
  - `probe_rereview_edges.py`（[round3-review-rereview-edges.log](../../.out/social-wiring-acceptance/round3-review-rereview-edges.log)）：R1 enabled 中途关闭 flush 后 0 模板/0 npy/0 active 人物；R2 auto_update 关闭后 `scope_after:['enroll']`、`auto_update_attr:false`、`deferred_update_after_flush:{accepted:false, reason:'auto_update_disabled'}`、`template_count:1`；R3 同 registry 重开 409、新 registry 同 call_id 得到不同 notice_ref 与不同 consent；R4 `_social_data_root==DATA_ROOT`（两用例 mismatch false）。
  - `probe_dryrun_copy.py`（[round3-review-dryrun-copy.log](../../.out/social-wiring-acceptance/round3-review-dryrun-copy.log)）：`files_seen_during_dry_run=[]`（该探针只放了 voiceprints decoys，无 events/snapshot）、`temp_is_real:false`、`temp_exists_after:false`、`result_dry_run:true`。
  - `probe_sidecar_csrf.py`（[round3-review-sidecar-csrf.log](../../.out/social-wiring-acceptance/round3-review-sidecar-csrf.log)）：恶意 Origin+text/plain 的 `/call/open`/`/call/utterance`/`/call/end` 全部 403 `E_FORBIDDEN_ORIGIN`、无 ACAO；临时根 `persons/persons_active/events/templates/npy_count` 全 0、`settings_enabled:false`。
  - `probe_m6_compat.py`（[round3-review-m6-compat.log](../../.out/social-wiring-acceptance/round3-review-m6-compat.log)）：`embed_available.available:true, legacy_verify_available:false`；无 Origin/Bearer 的普通 JSON `/embed` 200 `ok:true` 返回 256 维；`application/json; charset=utf-8` `/call/open` 200 `ok:true, effective:false`（默认关闭）。
  - `probe_cross_root_profiles.py`（[round3-review-cross-root-profiles.log](../../.out/social-wiring-acceptance/round3-review-cross-root-profiles.log)）：`candidate_roots` 仅 env 根、`loaded_social_profiles` 仅 `p_env_only`、`leaked_fake_production_profile:false`。
  - `probe_ingest.py`（[round3-review-ingest.log](../../.out/social-wiring-acceptance/round3-review-ingest.log)）：F6 dry_run `new_events:0`、`state_file_written:false`、`pending_proposals_after:0`、旧 claim 仍 active；随后真实 run `created:1, duplicates:0`；F5 候选存储异常首跑 `ok:false, errors:1, retryable:true, cursor_after:0`，重试 `collected:1, created:1, proposals_after_retry:1`。
  - `probe_core.py`（[round3-review-core.log](../../.out/social-wiring-acceptance/round3-review-core.log)）：退出 1 是因其 F11 仍断言已废弃的旧契约「end 后同 call_id 可再开」（新契约要求 409 `E_CALL_ID_REUSED`，代码在 `open_call` 抛 `CallReuseError`）；属评审旧探针未同步契约，不判产品回归。新契约由 A3 与 `probe_r3_r2_fixes` 独立验证。
- **Reviewer `probe_final_r2.py`** 见 R3.1/R3.2。

### R2.4 R2 复核结论

**PASS**：R2-M1、R2-M2、R2-L1、R2-L2 全部关闭；无新增产品缺陷或回归。期间失败均来自探针自身假设或解释器环境（见 R3.3 披露），修正后独立实跑全绿。

---

## R3 复核（最终，第四轮）

### R3.1 R3-M1：在途 update job 直接重读磁盘 settings（无任何 registry 调用）

- **修复点只读核对**：`runtime/fish_runtime/lifekernel/social/call_voice_session.py` 新增 `_refresh_settings_authorization()`：settings-backed 会话直接 `voice_settings.read_voice_settings(self._settings_root)` 同步 `auto_update`/`policy.scope`/enabled/notice_text/notice_version；`_job_update` 在**入口**与**调用 `custody.consider_update` 之前**均调用该检查；override-opened 测试会话保持内存授权不变。
- **独立探针 `probe_r3m1_final.py`（6/6 PASS）**：命令 `py312 -X utf8 .out/social-wiring-acceptance/probe_r3m1_final.py`（exit 0；日志 [round3-r3m1-final.log](../../.out/social-wiring-acceptance/round3-r3m1-final.log)、证据 [round3-r3m1-evidence.json](../../.out/social-wiring-acceptance/round3-r3m1-evidence.json)）。每个场景为独立临时根，预置已校准 owner + confirmed template + 显式合成向量；owner 只调用 `write_voice_settings` 写盘，**不调用任何 registry/status/open 同步接口**；释放 barrier 后 `flush_pending`。6 个场景全部 PASS：
  1. **Entry gate（stale 会话仍允许）**：open 后 session 仍 `auto_update=true, scope:['enroll','auto_update']`；先写 `auto_update=false`，再送 matched utterance（触发 queued update job）；job 入口重读磁盘后直接拒绝：`worker_get_template_calls=0`、`consider_update_calls=0`、`update={accepted:false, reason:'auto_update_disabled'}`、`template_count=1`、`template_versioned_events=0`；结束后 session 为 `auto_update:false, scope:['enroll'], effective:true`。
  2. **Mid-job get_template barrier + `auto_update=false`**：`worker_get_template_calls=1`、`consider_update_calls=0`、`update={accepted:false, updated:false, reason:'auto_update_disabled'}`、`template_count=1`、`active_template_count=1`、`template.versioned=0`、session scope `['enroll']`/auto_update false/effective true。
  3. **Mid-job scope 缩减**（`{auto_update:false, scope:['enroll']}`）：`consider_update_calls=0`、`auto_update_disabled`、template_count 1、versioned 0、scope `['enroll']`。
  4. **Mid-job `notice_text` 变更**：`consider_update_calls=0`、template_count 1、versioned 0；session `enabled:false, policy_none:true, effective:false`。
  5. **Mid-job `notice_version` 变更**：同上 disabled/policy None/effective false、template_count 1、versioned 0。
  6. **Mid-job `enabled=false`**：同上 disabled/policy None/effective false、template_count 1、versioned 0。
- **评审原探针 `probe_final_r2.py` 复跑（PY312，exit 0）**：日志 [round3-review-final_r2.log](../../.out/social-wiring-acceptance/round3-review-final_r2.log)。F-R2-1：`entered_get_template:true`、`session_attrs_before_any_registry_sync:{session_auto_update:true, scope:['enroll','auto_update']}`、`registry_status_called_after_write:false`、`consider_update_entered:0`、`final_update_result:{accepted:false, updated:false, reason:'auto_update_disabled'}`、`flush_done:true`、`template_count:1`、`active_template_count:1`，账本 `ledger_event_kinds` 无 `template.versioned`（仅 consent.recorded/template.enrolled/calibration.recorded/match.recorded/consent.recorded）。F-R2-2：初始 effective true/auto_update false/scope `['enroll']`；中途开启 auto_update 后 session 同步为 true/scope `['enroll','auto_update']`；改 notice 后 effective false，改回仍 false、`session_enabled_final:false, policy_final:null`。F-R2-3：两次 notice_ref `call:same-call-id:6aa19b8080c86d5665ee7050` vs `call:same-call-id:68aea039b5f01f4f984cc491` 唯一，旧同意撤销后新会话 `new_effective_after_old_revoke:true, new_globally_denied_after_old_revoke:false, new_utterance_after_old_revoke_reason:'ok'`；新同意自己撤销后 `new_effective_after_own_revoke:false`、utterance `consent_denied/persisted:false`。F-R2-4：`files_seen_during_dry_run=['state\social\events.jsonl','state\social\snapshot.json']`、`temp_is_real:false`、`temp_exists_after:false`、`real_social_tree_unchanged:true`、`contains_biometric_ext:false`、`contains_custody_or_settings:false`。`probe_rereview_edges.py` R1–R4 同轮重跑仍正常（见 R2.3）。

### R3.2 最终代码全场景复跑（A / B / C / D / E）

- **A 真实 ONNX 侧车**（`probe_a.py`，PY311，真实 `speaker_service.py` 子进程随机端口 + 临时根；**48/48 PASS**；日志 [round3-probe_a.log](../../.out/social-wiring-acceptance/round3-probe_a.log)、证据 [round3-A-evidence.json](../../.out/social-wiring-acceptance/round3-A-evidence.json)）：A1 `/health available:true`、`/embed` 256 维归一化、`/diarize` speech 且递归无 embedding/vector/quality 键；A2 默认关闭 settings false、`/call/open` enabled/effective false、`/diarize` 无 voiceToken、显式 embedding `/call/utterance` 零写入、`/call/end` 两次幂等（ended true→false）；A3 `notice_ref='call:call_on_acceptance_1:6464cc9ac73d6452c83bc114'`（另一 call_id `call:call_nonce_probe_other:e843a732436a9a6bb686f4c9`，互异且同 active call 重开返回同 ref），两次真实 `/diarize` 得一次性 token、两次 `/call/utterance`（token+text+utterance_id）均 `ok:true, qualified:true`、无 embedding/vector，两次群组稳定 `v1`，token 复用 `E_UNKNOWN_TOKEN`，跨 call token 被拒且原 call 仍可消费，`/call/end` 返回 summary；end 后同 call_id 重开 409 `E_CALL_ID_REUSED`；临时根出现 1 张 provisional 初识人物 + 1 个 active acquaintance 模板 + 匹配 policy notice_ref 的 consent；无音频、仅 1 个模板 `.npy`、events.jsonl 无 embedding/vector 键或 `.wav` 文件名。A4 拒绝文本→`reason:opted_out, label.opted_out:true`，同 cluster 新 token 普通文本与显式同 cluster embedding 仍 `opted_out` 零持久，无新增初识卡/模板/consent。A5 `/call/confirm` 把 v1 绑定到 `p_owner`（label 解析“阿澈”）、初识卡 merged 无活跃重复、模板变 confirmed/active 绑定 p_owner；未校准后续 utterance fail-closed（`uncalibrated`/无 person_id）；`/call/reject` 隔离 v1 并 quarantine 模板（active→quarantined），旧 cluster 变 `speaker_isolated`，新通话不复活旧绑定/模板。
- **B 真实 HTTP + 真实 Chrome**（`probe_b.py` + `chrome_probe_b3.mjs`，PY312 宿主/PY311 侧车、随机端口与临时根；**49/49 PASS**，Chrome **9/9 步骤**；日志 [round3-probe_b.log](../../.out/social-wiring-acceptance/round3-probe_b.log)、[round3-B3-browser.log](../../.out/social-wiring-acceptance/round3-B3-browser.log)、证据 [round3-B-evidence.json](../../.out/social-wiring-acceptance/round3-B-evidence.json)、[round3-B3-browser-evidence.json](../../.out/social-wiring-acceptance/round3-B3-browser-evidence.json)）：B1 未带 `X-Lysmor-Owner` POST enroll/settings 403、跨源 Origin/非 loopback Host 403、GET `/social`/`/social.js` 200 且 HTML 含全部新增 UI 元素（含 `voiceCalibPanel`）、enroll body 放宽 16MB 非声纹仍 1MB；B2 真实 HTTP consent→enroll（真实 ONNX 提取 WAV，合成且临时根标注 SYNTHETIC）200 返回 template 且响应无 embedding/vector/path，无同意 enroll 403，未校准 match `uncalibrated` 无确认；校准 2 身份×2 合成 WAV → threshold `0.788499785749253`、margin_threshold `0.3070518905044588`、sample_count 4、identity_count≥2（实测 2）、provenance `synthetic-acceptance`；校准后 match owner `confirmed`/score `1.0`/margin `1.0`/阈值与边距均满足，被拒 p_friend 音 `unknown`/score `0.588645708402214`/below_threshold；bind/reject 成功；GET `/voiceprints` 含 settings+calibration 摘要无向量；settings true/false 持久化读回、非法类型与未知字段 400 且不改变设置；B3 真实 Chrome headless CDP（Windows Chrome 158，1440×1200 窗口/viewport 1414×1100）：真实点击选择人物、settings 开关/文本输入保存并回读 checkbox 与 API true、真实 file input 上传 WAV 点 enroll → 成功 banner+UI 模板、点试认 → UI 显示 confirmed 分数/阈值、DOM 无 embedding/vector 字段、无 JS 异常/console 错误；截图 [round3-ui-voice.png](../../.out/social-wiring-acceptance/round3-ui-voice.png)（206,038 bytes，最新 [ui-voice.png](../../.out/social-wiring-acceptance/ui-voice.png)），DOM 存证 [round3-ui-voice-dom.html](../../.out/social-wiring-acceptance/round3-ui-voice-dom.html)。L-1 校准 UI 总量真实拦截：6×2MB=12MB raw > 11MB 上限，真实 file input+点击加入后显示错误“校准样本总大小过大（服务端单次最多约 16MB）…”且 0 次 calibrate fetch、样本列表仍 0；B4 所有 HTTP 响应递归扫描无 vector/embedding/path/长数值数组，临时根无音频文件、state/social 文本无向量/音频载荷或 fixture 文件名、向量仅以 `.npy` 存于 `voiceprints/templates`，metadata（custody/settings/calibration/events/snapshot）齐全。
- **C 插件接线**：`node --test tests/social-call-voice.test.mjs` → **10 tests / 10 pass / 0 fail**（随机端口真实本地 fake sidecar HTTP；覆盖 `/call/start`→`/call/open`、`/call/end` 或 TTL→`/call/end`、`/diarize` callId+voiceToken、`/voice/say` 控制分支 token+text→`/call/utterance`、sidecar 失败不阻塞、旁人/未知 acquaintance 仍忽略、响应无向量；日志 [round3-node-social-call-voice.txt](../../.out/social-wiring-acceptance/round3-node-social-call-voice.txt)）；社交相关 Node `social-*.test.mjs` → **33 tests / 33 pass / 0 fail**（[round3-node-social-all.txt](../../.out/social-wiring-acceptance/round3-node-social-all.txt)）；`src/lib` 同步：49 源文件 + 49 lib 文件逐字节 SHA-256 比对 **diffs=0**（[round3-C-src-lib-sync.txt](../../.out/social-wiring-acceptance/round3-C-src-lib-sync.txt)）。
- **D 真实 SQLite 抽取 / dry_run / 失败重试 / 工具入口**：最终代码重跑 **32/32 PASS**（见 R2.2；[round3-D-evidence.json](../../.out/social-wiring-acceptance/round3-D-evidence.json)、[round3-probe_d.log](../../.out/social-wiring-acceptance/round3-probe_d.log)）。
- **E 全量测试（最终代码独立实跑）**：
  - Python：`py312 -X utf8 -m unittest discover -s tests -p "test_social_*.py" -v` → **Ran 284 tests in 44.196s — OK**（18 个 `test_social_*.py` 模块，0 FAIL/ERROR；[round3-py-social-discover.txt](../../.out/social-wiring-acceptance/round3-py-social-discover.txt)）。
  - 插件全量：`node --test tests`（`dsh-plugin/lysmor-companion`）→ **981 tests / 980 pass / 1 skip / 0 fail**（duration_ms 71346.0748；[round3-node-all.txt](../../.out/social-wiring-acceptance/round3-node-all.txt)）；`social-call-voice` 10/10；社交相关套件 33/33。
  - `src/lib`：49/49 文件逐字节一致（diffs=0；[round3-C-src-lib-sync.txt](../../.out/social-wiring-acceptance/round3-C-src-lib-sync.txt)）。

### R3.3 真实数据保护、进程、清理与失败/缺陷清单

- **真实数据 hash baseline vs after**：[round3-baseline-data.sha256](../../.out/social-wiring-acceptance/round3-baseline-data.sha256) 与 [round3-after-data.sha256](../../.out/social-wiring-acceptance/round3-after-data.sha256) 均覆盖 72 个文件；diff **仅** `data/state/house-state.json`（运行中 8005 房屋服务按墙钟持续更新：本测试收尾时 mtime 19:35:09，再次抽查哈希继续变化；首轮/第二轮已同样观察，非本测试调用或写入）。真实 `data/state/social/.events.lock`、`events.jsonl`、`snapshot.json` 三个文件 SHA-256 与 baseline 完全一致（创建/修改时间分别为 16:59:32、17:24:58，未被本轮触碰）；`data/state/social/voiceprints` 仍**不存在**，无真实设置/校准/声纹/模板/提案/音频产生。
- **运行中服务未重启/未停止**：收尾监听 8765 PID **203748**、59201 PID **208444**、62258 PID **188460**（DSH Web GUI）、8005 PID **57200**，均与 baseline 一致；进程扫描仅见原有 8765 `speaker_service.py --host 127.0.0.1 --port 8765`（PID 203748），无临时端口侧车/webchat/Chrome 探针残留。未执行 `git checkout/reset/clean`；未修改生产源码/测试/合同/其他文档（只写 `.out/social-wiring-acceptance/` 探针/证据与本报告）。
- **临时根/进程清理**：`round3-A-evidence.json`、`round3-B-evidence.json`、`round3-D-evidence.json`、`round3-fixes-evidence.json`、`round3-r2-fixes-evidence.json` 的 `temp_root_cleaned:true`；`probe_r3m1_final.py` 每个场景 finally `rmtree` 临时根并恢复 env；按探针前缀 `lysmor-wire-*` / `lysmor-r2-fixes-*` / `lysmor-r3-fixes-*` / `lysmor-r3m1-*` / `lysmor-l1-files-*` / `lys-mor-ingest-dryrun-*` 收尾扫描 `leftover_count=0`；B3 Chrome headless 进程、user-data-dir 与 6×2MB 临时文件已清理。
- **失败/产品缺陷：0 条（0 FAIL、0 Blocker、0 High、0 Medium、0 Low）。** 如实披露探针自身修正（均非产品缺陷）：
  1. R2-M1a 初版探针要求 update dict 含 `updated:false`，实际 `_maybe_auto_update` 拒绝结构为 `{accepted:false, reason:'auto_update_disabled'}`（无 `updated` 键）；改为核验拒绝原因、template_count 与 versioned 后 PASS。
  2. R2-M2 初版用全局 `status().get('templates')` 计数（全局 status 按设计只返回计数与 persons 摘要，无全局 templates 列表），假 FAIL；改用 `template_count>=1` 核验后 PASS（实测 template_count 1）。
  3. R3-M1 entry 场景初版把 `check()` 写在 `end_call()` 之后，end 后 `effective_enabled` 变 false 造成假 FAIL；将断言移到 end 前并复跑 6/6 PASS。
  4. `probe_r2_fixes.py` 的 M-6 段若用 PY312 进程内 import `speaker_service` 会因该解释器缺可选依赖 `librosa` 报 `missing_dependency:librosa`（环境性）；按项目约定用 PY311 重跑 24/24 PASS（生产侧车始终 PY311）。
  5. 评审旧 `probe_core.py` 的 F11 仍断言已废弃契约「end 后同 call_id 重开成功」，当前按新契约返回 409 `E_CALL_ID_REUSED`，因此该旧探针 exit 1；属探针未同步契约，不判产品回归，新契约由 A3 与 `probe_r3_r2_fixes.py` 独立验证。
- **非阻塞观察（保留）**：H-2 在途 enroll 被拒绝后保留 `person.created`+`person.deleted` 最小 deleted 审计墓碑与会话级全局 consent（无 active 卡/模板/npy/person-level consent）；dry_run 返回预览计数但真实根零字节写入；Windows 上未发送 >16MB 完整 enroll body（仍以 `Content-Length:17,000,000` 头探针验证 413 与 1.2MB audio 放行/非音频 413 边界）。

### R3.4 已知限制 / 未覆盖（最终保留）

1. **合成音频不代表真人识别准确率**：A1/A3 与 B2 均为合成多频/调幅 WAV + 真实 WeSpeaker ONNX 提取/嵌入；B2 校准仅 2 身份×2 份合成 WAV（`provenance:'synthetic-acceptance'`，明确非真人），阈值 `0.7885`、边距阈值 `0.3071`、match 分数 `1.0`/`0.5886` 仅合成样本观测；未做真人 EER/ROC、噪声/设备/口音/多人重叠评估，不得宣称真人识别准确率。
2. **未在真实生产数据校准、未重启现有服务**：真实 `data/state/social/voiceprints` 不存在，未写真实 settings/校准/声纹/模板/提案；运行中的 8765/59201/DSH 未重启，仍在跑旧进程内存代码；本轮最终结论仅针对当前磁盘实现与随机端口临时实例，不代表活进程已加载修复。
3. **A3 以外使用合成 embedding**：A5 确认/拒绝、R2-M1/R3-M1 在途任务与设置同步、B-2 撤销、dry-run/ingest 探针等使用显式合成数值向量（契约与评审测试允许）；未在真实通话中验证校准后的自动确认/自动更新端到端路径。
4. **插件侧未在真实 DSH 活宿主 + 真实 ONNX 侧车走完整 `/voice/say`**：C 的真实本地 fake sidecar 仍在 Node 测试进程内；真实侧车响应形状（`ok:true` 等）由 A 独立验证，插件逻辑由 10+33 项 Node 测试验证；未测真实麦克风/WebRTC/VAD/ASR/真实通话管线与独立 OS 子进程 sidecar。
5. **Chrome 覆盖范围**：仅 Windows Chrome 158 headless CDP（1440×1200 窗口，实测 viewport 1414×1100）；覆盖选择人物、settings 开关/输入/保存回读、file input enroll、match、L-1 超总量拦截、截图与 DOM 扫描；未逐一点击绑定/拒绝/校准提交/解绑/撤销/回滚/删除 UI 按钮（由 B2 真实 HTTP 与库/A 场景覆盖）；L-1 用 12MB raw 触发 11MB 上限，15.5MB 估算体分支由源码/VM 检查覆盖，未构造贴边合法负载；未测 Firefox/Safari/移动端/无障碍。
6. **其他未覆盖**：D 用 fake_llm（未真实 LLM）；未等待 24h 真实周期触发（代码路径 + 注入 runner 探针 + 既有测试覆盖）；未做并发压力/多进程锁/断电原子性/真实 Windows >16MB 完整发送；R3-M1 以进程内 `CallVoiceSession` barrier/无 registry 同步探针与评审 `probe_final_r2.py` 复验，真实 HTTP 侧车继承同一会话实现（R2-M1e 已覆盖 HTTP 侧车中途 auto_update/notice_text 同步），但未在真实通话调度器中实测。

### R3.5 最终结论（取代此前所有阶段性结论）

**最终结论：PASS（验收通过，0 FAIL，0 阻塞/一般/轻微产品缺陷）。** 修复后的实现通过非作者最终复验：R3-M1 独立专项 6/6（含无 registry 同步的 entry gate 与 5 个 mid-job 场景）、R2 残留专项 21/21、首轮修复专项 24/24、真实 ONNX 侧车 A 48/48、真实 HTTP + Chrome B 49/49（Chrome 9/9 步，含 L-1 校准大小拦截）、真实 SQLite 抽取 D 32/32 全 PASS；E 全量 Python 18 文件 **284/284 OK**、插件 Node **981（980 pass / 1 skip / 0 fail）**、`social-call-voice` **10/10**、社交 Node 33/33、`src/lib` 49 文件 **diffs=0**。真实 `data/state/social` 三文件哈希零变化、无真实 voiceprints/校准/提案/声纹/音频；`data/` 仅运行中的房屋服务持续更新 `data/state/house-state.json`（非本测试写入），8765/59201/DSH 未重启，自起临时进程/根全部清理。上述合成音频不代表真人识别准确率、未在生产校准/未重启现有服务等已知限制与探针自身修正均已如实披露。

### R3 复核证据文件索引
- R2 残留：[probe_r3_r2_fixes.py](../../.out/social-wiring-acceptance/probe_r3_r2_fixes.py)、[round3-r2-fixes.log](../../.out/social-wiring-acceptance/round3-r2-fixes.log)、[round3-r2-fixes-evidence.json](../../.out/social-wiring-acceptance/round3-r2-fixes-evidence.json)；首轮回归 [probe_r2_fixes.py](../../.out/social-wiring-acceptance/probe_r2_fixes.py)、[round3-fixes.log](../../.out/social-wiring-acceptance/round3-fixes.log)、[round3-fixes-evidence.json](../../.out/social-wiring-acceptance/round3-fixes-evidence.json)；评审探针日志 [round3-review-rereview-edges.log](../../.out/social-wiring-acceptance/round3-review-rereview-edges.log)、[round3-review-dryrun-copy.log](../../.out/social-wiring-acceptance/round3-review-dryrun-copy.log)、[round3-review-m6-compat.log](../../.out/social-wiring-acceptance/round3-review-m6-compat.log)、[round3-review-cross-root-profiles.log](../../.out/social-wiring-acceptance/round3-review-cross-root-profiles.log)、[round3-review-sidecar-csrf.log](../../.out/social-wiring-acceptance/round3-review-sidecar-csrf.log)、[round3-review-revoke.log](../../.out/social-wiring-acceptance/round3-review-revoke.log)、[round3-review-ingest.log](../../.out/social-wiring-acceptance/round3-review-ingest.log)、[round3-review-core.log](../../.out/social-wiring-acceptance/round3-review-core.log)
- R3-M1：[probe_r3m1_final.py](../../.out/social-wiring-acceptance/probe_r3m1_final.py)、[round3-r3m1-final.log](../../.out/social-wiring-acceptance/round3-r3m1-final.log)、[round3-r3m1-evidence.json](../../.out/social-wiring-acceptance/round3-r3m1-evidence.json)、[round3-review-final_r2.log](../../.out/social-wiring-acceptance/round3-review-final_r2.log)、[round3-review-rereview-edges.log](../../.out/social-wiring-acceptance/round3-review-rereview-edges.log)
- A：[probe_a.py](../../.out/social-wiring-acceptance/probe_a.py)、[round3-A-evidence.json](../../.out/social-wiring-acceptance/round3-A-evidence.json)、[round3-probe_a.log](../../.out/social-wiring-acceptance/round3-probe_a.log)；B：[probe_b.py](../../.out/social-wiring-acceptance/probe_b.py)、[round3-B-evidence.json](../../.out/social-wiring-acceptance/round3-B-evidence.json)、[round3-probe_b.log](../../.out/social-wiring-acceptance/round3-probe_b.log)、[round3-B3-browser-evidence.json](../../.out/social-wiring-acceptance/round3-B3-browser-evidence.json)、[round3-B3-browser.log](../../.out/social-wiring-acceptance/round3-B3-browser.log)、[round3-ui-voice.png](../../.out/social-wiring-acceptance/round3-ui-voice.png)、[round3-ui-voice-dom.html](../../.out/social-wiring-acceptance/round3-ui-voice-dom.html)
- D：[probe_d_r2.py](../../.out/social-wiring-acceptance/probe_d_r2.py)、[round3-D-evidence.json](../../.out/social-wiring-acceptance/round3-D-evidence.json)、[round3-probe_d.log](../../.out/social-wiring-acceptance/round3-probe_d.log)；E：[round3-py-social-discover.txt](../../.out/social-wiring-acceptance/round3-py-social-discover.txt)、[round3-node-all.txt](../../.out/social-wiring-acceptance/round3-node-all.txt)、[round3-node-social-call-voice.txt](../../.out/social-wiring-acceptance/round3-node-social-call-voice.txt)、[round3-node-social-all.txt](../../.out/social-wiring-acceptance/round3-node-social-all.txt)、[round3-C-src-lib-sync.txt](../../.out/social-wiring-acceptance/round3-C-src-lib-sync.txt)
- 数据保护/实现快照：[round3-baseline-data.sha256](../../.out/social-wiring-acceptance/round3-baseline-data.sha256)、[round3-after-data.sha256](../../.out/social-wiring-acceptance/round3-after-data.sha256)、[round3-impl-sha256.txt](../../.out/social-wiring-acceptance/round3-impl-sha256.txt)、[round3-cleanup-check.txt](../../.out/social-wiring-acceptance/round3-cleanup-check.txt)

