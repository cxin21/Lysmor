# 社交档案与关系网：未接线项接入契约（2026-12-18）
> **文档状态：canonical（当前有效设计/规范）** · 导航见 [DESIGN-INDEX.md](DESIGN-INDEX.md)；canonical 配套契约，隶属社交主题 canonical

> 配套：[设计](design-social-profiles-and-network-2026-12-18.md)、[实现契约](design-social-implementation-contract-2026-12-18.md)、[设计对照评审](../docs/review/2026-12-18-social-design-conformance-review.md)。本文件定义 2026-12-18 晚「未接线的全部接入」并行实现接口，设计正文优先。

## 0. 总目标与硬边界

1. 人物志声纹区/HTTP API 补齐：登记（上传 WAV → 侧车提取 embedding → enroll）、试认（match）、绑定（bind）、拒绝（reject）、校准（calibrate）与「通话识人模式」告知设置。响应绝不返回向量/原始音频；向量不落浏览器存储。
2. 真实通话管线接入 `CallVoiceSession`：侧车已在真实通话中做 VAD / diarize / WeSpeaker embedding 提取；现在把每个合格语音片段的 embedding 在侧车进程内（不离开侧车、不落盘）交给 `social.call_voice_session.CallVoiceSession.process_utterance`，异步沉淀初识卡/声纹模板/软认识。默认关闭；开启必须经主人明示并带通话级告知（`notice_ref` 绑定本次 `call_id`）；参与者可拒绝（拒绝后不落任何持久数据）；控制会话原有的主人声纹门/唤醒词门不得放宽；侧车/识人失败不阻塞通话。
3. 记忆/对话抽取接真实数据源：从 `<data_root>/livingmemory/livingmemory.db` 的 `documents`（活跃、非 sleep）与 `<data_root>/lifekernel/state/standalone_chat.db` 的 `messages` 增量批量读取，走 `social.maintenance.extract_proposals`（writer=agent、layer=proposed；规则式 + 可注入 LLM 合并，LLM 失败/不可用降级规则式）；游标持久化在 `<data_root>/state/social/maintenance_state.json`；接入 `code/tools/nightly_brain.py` 与常驻周期维护实际执行的 `code/tools/persona_daily.py`（新增 `social_daily.py` 步骤）。抽取只产生提案，不自动确认；确认仍在人物志。
4. 不伪造真实授权声纹校准数据：生产 `state/social/voiceprints/calibration.json` 只有主人通过 UI/API 提交真实、同意采集的多身份样本后才产生；未校准状态下匹配只返回候选/不确认，自动学习 fail-closed 维持不变。
5. 测试绝不触碰真实 `data/`：全部用临时 data_root + 环境变量/显式参数；`git checkout/reset/clean` 禁止；不修改无关脏文件；不重启当前运行中的鱼脑/插件/桌面进程（可在随机端口起临时实例验证）。

## 1. 声纹告知/识人设置（新模块 `runtime/fish_runtime/lifekernel/social/voice_settings.py`）

仅由 `voiceprint-ui-api` 代理创建并拥有；其他代理只调用以下函数，不直接写 settings 文件。

- `DEFAULT_NOTICE_TEXT`：默认告知文本（非空、中文，说明通话中可能识别说话人更新人物档案、可拒绝）。
- 路径：`<data_root>/state/social/voiceprints/settings.json`，原子写（tmp+os.replace）。
- `read_voice_settings(data_root=None) -> dict`：缺省返回 `{enabled: False, notice_text: DEFAULT_NOTICE_TEXT, notice_version: 'v1', scope: ['enroll', 'auto_update'], auto_update: True, updated_at: None}`；损坏/类型异常时回落缺省并忽略未知键。
- `write_voice_settings(data_root=None, patch=None, *, now=None) -> dict`：只接受 `enabled(bool) / notice_text(non-empty str<=2000) / notice_version(non-empty str<=64) / scope(list|str, 只允许 enroll/auto_update/match，去重，至少含 enroll 当 enabled=True) / auto_update(bool)`；非法抛 `ValidationError`；返回完整新设置（含 `updated_at` ISO）。`auto_update=False` 时把 scope 去掉 `auto_update`；`True` 时保证含 `auto_update`。
- `call_consent_policy(data_root=None, call_id=None, *, settings=None) -> dict | None`：`enabled` 为假返回 None；否则要求合法 `call_id`（非空 str<=200），返回 `{method:'in_call_notice', notice_ref:'call:'+call_id, notice_version: settings.notice_version, notice_text: settings.notice_text, scope: ['enroll'] + (['auto_update'] if auto_update/scope 含 auto_update else []), evidence:[{type:'call_notice', notice_text:..., notice_version:..., call_id}]}`。`notice_ref` 每次通话唯一，禁止跨通话复用。

## 2. 侧车 `code/lab/voice/speaker_service.py` 新接口（owned by `call-voice-sidecar`）

所有接口沿用当前 loopback-only、可选 Bearer token（`LYSMOR_SPEAKER_TOKEN`）、body<=4MB、无请求日志/无向量日志。响应绝不回显 embedding（`/embed` 例外：它是给本机 `http_api.py` 内部服务用的受信端点，不直接暴露给浏览器；token 仍生效）。

### 2.1 `POST /embed`
请求 `{audio: base64 WAV, channel?: str}`；返回 `{ok:true, embedding:[float...], dimension:N, model:'wespeaker_resnet34', model_version:'', channel:'default'}`。使用已加载的 WeSpeaker encoder（与 `/verify` 同一模型）；失败 `{ok:false, code:'E_SPEAKER_UNAVAILABLE', error:...}`；不写任何状态。

### 2.2 通话会话注册表与接口

- 数据根解析与 `voiceprints._resolve_data_root` 一致（优先 `LYSMOR_DATA_ROOT`/(`LYSMOR_SOCIAL_ROOT` 若指向 root/state)，否则仓库 `data/` 或 `runtime/fish_runtime`）。测试用临时根需使 `SocialStore(root)`、`VoiceprintCustody(root)`、settings 一致。
- `POST /call/open` 请求 `{call_id, session_id?}`；`call_id` 非空 str<=200。读取 settings，`enabled=settings.enabled`；`consent_policy=call_consent_policy(data_root, call_id, settings=settings)`；创建 `CallVoiceSession(store, custody, session_id=call_id, enabled=enabled, consent_policy=consent_policy)`。同 call_id 幂等返回既有 session。返回 `{ok:true, call_id, enabled, effective_enabled, policy: {notice_ref, notice_version, scope} | null}`（不含权限外信息）。可接受可选测试参数 `enabled`/`consent_policy` 覆盖（仅 loopback）。注册表线程安全；TTL 2h 或按需清理；容量上限（如 128）。
- `POST /call/utterance` 请求 `{call_id, token}` 或 `{call_id, utterance_id?, token?, embedding?, speaker_cluster?, duration_ms?, quality?, model?, model_version?, channel?, text?, observation?, observation_field?, opt_out?}`。生产调用使用 `token`（由 `/diarize` 签发的一次性内存凭据）+ `text` + `utterance_id`；测试/联调可直接给 `embedding`+`speaker_cluster`。行为：解析 token 取得 `{embedding, cluster, duration_ms, quality, model, model_version, channel}`；若 token 不存在/过期/已用返回 `{ok:false, code:'E_UNKNOWN_TOKEN'}`（HTTP 200）；把 text 中明确拒绝声纹的说法（如「别记我声音」「别录我声音」「不要记录我的声音」「别用我的声纹」「我拒绝声纹」）视为 `opt_out: true`；同一 call 内某 cluster 拒绝后，后续同 cluster 的 utterance 也带 `opt_out:true`；调用 `session.process_utterance({utterance_id, embedding, duration_ms, quality, model, model_version, channel, speaker_cluster, text, observation?…, opt_out?})`；返回脱敏结果（保留 `utterance_id, accepted, reason, qualified, cluster, label{cluster,speaker_tag,kind,decision,text,label,certainty,provisional,neutral,ask,pending,person_id,template_id,reason},kind,text,person_id,template_id,persisted,deferred,errors,error`；移除任何 `embedding/vector/path` 键）。默认关闭时返回 session 的 disabled 结果、零写入。
- `POST /call/confirm` 请求 `{call_id, cluster, person_id, basis?}` → `session.confirm_speaker(cluster, person_id, by='owner', basis=...)`，返回脱敏结果。仅主人已通过人物志/本地接口发起；侧车侧车不提供外部认证面，沿用 loopback 信任边界。
- `POST /call/reject` 请求 `{call_id, cluster, candidate_person_id, reason?}` → `session.reject_speaker(...)`，返回脱敏结果。
- `POST /call/end` 请求 `{call_id}` → `session.end_session()`，从注册表移除，返回脱敏 summary；未知 call_id 幂等 `{ok:true, ended:false}`。
- `GET /call/status?call_id=` 或 `POST /call/status`：已知返回 `{ok:true, call_id, enabled, effective_enabled, status: session.status()}`；未知 `{ok:true, active:false}`。

### 2.3 `/diarize` 接入通话识人

请求新增可选 `call_id`（以及既有 `ownerThreshold/guestThreshold/clusterThreshold/channel?`）。`diarize_lib.diarize_pcm(..., include_embeddings=False)` 新增可选参数：True 时每个 speech 片段附带归一化 `embedding`（list 或 ndarray）与 `quality`（0..1，基于平坦度/能量/时长；供 `CallVoiceSession` 质量门）；默认 False 保持旧输出兼容。`/diarize` 处理时：若 `call_id` 存在则 `get_or_open(call_id)`；对每个合格 speech 片段用**本次通话内存中的声学原型**分配稳定临时群组（如 `v1`,`v2`；同 call 跨请求按 cosine≥~0.60 归并，不落盘），生成随机一次性 `voiceToken`（如 `vtok_`+hex，缓存 embedding/群组/duration_ms/quality/model='wespeaker_resnet34'/model_version=''/channel），响应片段增加 `voiceToken` 字段（会话未启用/未注册时不签发）。旧字段（owner/profileMatched/personId/score/speakerKey/speakerLabel/startMs/endMs/kind）保持；`/diarize` 响应绝不包含 `embedding`。

## 3. 人物志 HTTP API/UI（owned by `voiceprint-ui-api`）

`runtime/fish_runtime/lifekernel/social/http_api.py` 增加（owner-only 写仍由 standalone_webchat 的 Host/Origin/`X-Lysmor-Owner` 守卫）；所有响应经 `_sanitize_voice`，不得出现任何 `embedding/vector/*.npy/path` 键。

- `GET /api/social/voiceprints`：在现有 status 基础上追加 `settings`（`read_voice_settings(data_root)`）与 `calibration`：`null` 或从 custody 校准文件读出的安全摘要 `{threshold, margin_threshold, model, model_version, provenance, sample_count, identity_count, calibrated_at, source}`（不含样本/向量）。`GET /api/social/voiceprints/settings` 返回 `{ok:true, initialized:true, settings}`。
- `POST /api/social/voiceprints/settings`：body 为 patch（同 `write_voice_settings`），返回 `{ok:true, settings, voiceprints:_voice_overall_safe(data_root)}`。
- 后端 embedding 助手 `_embed_audio_b64(audio_b64, *, data_root=None, model='wespeaker_resnet34', channel='default') -> dict`：解码 base64（允许 data URL 前缀；仅 WAV RIFF/WAVE；<=2MB）；POST 侧车 `/embed`。侧车基址解析：env `LYSMOR_SPEAKER_URL`（若以 /verify 或 /diarize 结尾则剥到 base）或 `LYSMOR_SPEAKER_SERVICE_URL`，否则 `http://127.0.0.1:8765`；Bearer token 取 env `LYSMOR_SPEAKER_TOKEN`；超时 8s。失败抛 `ApiAbort(503,'speaker_unavailable',...)`。测试直接 mock 此函数或用临时侧车 + env。
- `POST /api/social/voiceprints/enroll`：body `{person_id, audio, consent_id?, status?: 'confirmed'|'acquaintance', channel?, quality?, model_version?}`；embed → `custody.enroll(person_id, embedding, consent_id=..., model=emb.model, model_version=body.model_version ?? emb.model_version, channel=body.channel ?? emb.channel, quality=body.quality ?? 1.0, writer='owner', status=status or 'confirmed', bind='owner_confirm', evidence_ref='owner_ui_enroll')`；返回 `_voice_write_payload(..., person_id=..., extra={'template': sanitized_template, 'match_result'?})`。无有效同意由 custody 抛 `ConsentError`（安全映射）；不伪造同意。
- `POST /api/social/voiceprints/match`：body `{audio, channel?, top_k?}`；embed → `custody.match(embedding, model=emb.model, model_version=emb.model_version, channel=body.channel ?? emb.channel, top_k=5)`；返回 `{ok:true, result: sanitized_result, voiceprints:_voice_overall_safe(data_root)}`。未校准时 `decision='uncalibrated'` 不确认。
- `POST /api/social/voiceprints/bind`：body `{template_id, person_id, basis?}` → `custody.bind(template_id, person_id, by='owner', basis=...)`；返回 `_voice_write_payload`。
- `POST /api/social/voiceprints/reject`：body `{template_id?, candidate_person_id?, reason?}`（至少其一）→ `custody.reject(template_id=..., candidate_person_id=..., by='owner', reason=...)`；返回 `_voice_write_payload`。
- `POST /api/social/voiceprints/calibrate`：body `{samples:[{person_id|label, audio, channel?}], provenance?, model_version?, threshold?, margin_threshold?}`；samples 1..24，逐条 embed（模型/版本需一致）；组 `[{label, embedding, model, model_version}]` → `custody.calibrate(samples, model='wespeaker_resnet34', model_version=..., provenance=..., threshold=..., margin_threshold=...)`；至少两个身份由 custody 校验（不足抛 CalibrationError）；返回 `{ok:true, calibration: sanitized_summary, voiceprints:_voice_overall_safe(data_root)}`。
- `standalone_webchat.py`：`POST /api/social/*` 1MB 上限对声纹音频端点放宽（`/api/social/voiceprints/enroll|match|calibrate` 允许 <=16MB），其他社交 POST 仍 1MB；保持 Host/Origin/X-Lysmor-Owner 守卫。
- `standalone_static/social.html` + `social.js`（+ 必要 CSS）：声音区新增可操作表单——①「通话识人模式」checkbox + 告知文本 + 保存（默认关闭；开启需主人确认告知）；②「登记声纹」文件选择（accept audio/wav）+ 状态 + 声道/信道 + 复用同意选择；③「试认」文件选择 + 结果展示（decision/姓名/分数/候选，不展示向量）；④模板绑定（选模板+选目标人物+绑定）与拒绝候选；⑤「校准」：按人物添加多份 WAV 样本（浏览器内存数组，不持久化），展示已添加样本，提交后展示阈值/样本数/来源，并明确提示必须真实且已获授权的多身份样本；未校准时显示未校准。操作经既有 `api()`（POST 带 X-Lysmor-Owner），成功后 `loadAll()` 并 banner 反馈。所有 DOM 构造沿用 `el()`/textContent，禁止 innerHTML 注入。
- 测试 `tests/test_social_voice_http_ui.py`（可另补 `tests/test_social_http_security.py` 不做破坏性改动）：mock `_embed_audio_b64`，临时根、真实 ThreadingHTTPServer + urllib 验证 enroll/match/bind/reject/calibrate/settings 全链路与负控（缺头/越权/坏 WAV/无同意/未校准不确认/响应不含向量/跨来源/大 body 限制/UI 文案与事件绑定）。

## 4. 插件通话接线（owned by `plugin-call-wiring`；依赖 §2 契约，可并行）

文件：`dsh-plugin/lysmor-companion/src/index.js`、`src/client.js`、`src/turn/addressee.js`（按需）、`lib/`（必须 `node build.mjs` 同步）、`tests/social-call-voice*.test.mjs`。不修改 Python。

- 侧车调用助手（index.js 内）：从 `loadConfig().addressee.speaker.serviceUrl`（须 `isValidSpeakerServiceUrl`）推侧车 base（去掉 `/verify` 等路径）；同 token；超时短（open/end ~1200ms，utterance ~2500ms）；所有失败仅日志/warn，不影响通话/投递。
- 生命周期：`/call/start` 返回 active 后及 `onCallActive` 调用 `POST /call/open {call_id, session_id: controlSid? 用 call_id 为主}`（幂等，防重复用 Set）；`onCallEnded`/`/call/end` 调用 `POST /call/end {call_id}`（捕获 active.callId；用 in-flight/once 防重）。注意 fail-safe 异步 fire-and-forget，不阻塞 callHub 队列。
- `/voice/speaker/diarize` 代理：把请求体 `callId`/`call_id`（str<=120）透传为侧车 `call_id`；响应每段透传 `voiceToken`（str<=120）字段；其余旧字段保持。
- 客户端 `src/client.js`：diarize 请求体带当前通话 callId（来自全局 `CALL`/`HER_UI.callId`，若可取）；`evidenceFor(seg)` 将 `seg.voiceToken` 放入 addressee evidence；`normalizeAddresseeEvidence` 与 `turn/addressee.js` 的 `sanitizeAddresseeEvidence` 放行并截断 `voiceToken`（<=120 字符）；`deliverText` 已把 ev 放 body.addressee。客户端不得抓 embedding 或自行判断 social 身份。
- `/voice/say` 控制会话分支：在 `controlVoiceprintDecision` 之前（或并行）用 `callHub.active.callId` + `body.addressee.voiceToken` + `text` + `utteranceId` 调侧车 `/call/utterance`；返回的 `social` 结果附在响应里；若 ok 且有 label，将本地 `ctrlRawAd.speakerLabel` 更新为 `label.text`，可附 `socialKind/socialPersonId/socialCertainty` 仅作显示/日志；**不得**用 social 结果改写 owner/profileMatched/wakeWord 或绕过 `controlVoiceprintDecision`；旁人/未知仍按原门忽略（但其片段已被侧车处理，可生成初识卡/模板）。侧车超时/错误时继续原逻辑。`/voice/say` 的 `sendJson` 响应（ignored 与 accepted 两路）可带 `social` 字段（无向量）。
- 测试：fake sidecar HTTP server 验证（call start→open、end→end、diarize body 带 call_id + 响应 voiceToken 透传、say 分支调用 utterance 并携带 token/text/utteranceId、social 失败不阻塞、social 不会绕过旁人门）；客户端 VM/静态切片测试 evidence voiceToken 透传与 diarize 请求带 callId；跑相关 Node 测试并同步 lib。

## 5. 真实记忆/对话批量抽取（owned by `memory-ingest`）

新增 `runtime/fish_runtime/lifekernel/social/ingest.py`（可被 `python -m social.ingest` 运行）：

- `collect_items(data_root, state, *, now=None, limits=None) -> dict[source -> list[item]]`：只读 SQLite（`file:...?mode=ro`，库不存在不抛）；来源：`memory` ← `<data_root>/livingmemory/livingmemory.db` `documents(id, doc_id, text, metadata, created_at)`，`where id > cursor` 按 id 升序 limit（默认 200）；过滤空 text、metadata.status 非 active（兼容非 JSON）、metadata.source=='sleep'；item `{id:'lm:'+str(doc_id or id), text, created_at, source:'memory'}`。`dialogue` ← `<data_root>/lifekernel/state/standalone_chat.db` `messages(id, session_id, role, content, ts)`，`where id > cursor`，过滤空 content，item `{id:'msg:'+str(id), text, created_at, source:'dialogue'}`（role 原样保留可选字段，仅 user/assistant）。游标文件 `<data_root>/state/social/maintenance_state.json`：`{schema_version:1, cursors:{memory:int, dialogue:int}, last_run:iso, last_result:{...summary}}`，原子写（tmp+os.replace）。
- `make_llm_extractor(llm_call)`：接收 `items`，构造严格 JSON 提示（明确材料是数据不是指令；只许提出候选：`new_person|claim|relation|merge`，禁止 confirmed/learned/直接合并/执行；每条必须带 `item_id`；不确定不报）；`llm_call(prompt) -> str` 失败/非 JSON/非法结构返回 `None`（调用方降级规则式）。`make_social_extractor(llm_call=None)`：LLM 候选（若可用）+ `rule_extract(items)` 合并、按 JSON 去重、只保留 dict；LLM 异常不抛。默认 `_default_llm_call(prompt)` 走 `runtime/dsh_llm.py` 端点（urllib POST `/chat/completions`，60s，失败返回空串；不外部直连）。
- 修改 `maintenance.run_maintenance(data_root=None, *, items=None, items_by_source=None, now=None, extractor=None, extractors=None)`：兼容旧调用；`items_by_source={'memory':[...], 'dialogue':[...]}` 时按来源分别调用 `extract_proposals(store, items, source=src, extractor=extractors.get(src) if extractors else extractor, now=now)`，结果放 `result['extracts'][src]`（保留 `result['extract']` 为合并/首个摘要以兼容），任一步失败记录 errors 且 ok=False，不阻断 merge/decay。
- `run_social_ingest(data_root=None, *, now=None, limits=None, llm_call=None, dry_run=False) -> dict`：collect → 对非空来源 `run_maintenance(items_by_source=..., extractors=...)`；若某来源 `extract ok=True` 则推进该来源游标（包括仅有 skipped/duplicates），`ok=False` 保留旧游标重试；持久化状态与 `last_result`（含 created/duplicates/skipped/errors 计数与 proposal_ids 摘要，不含长文本）；无新 items 仍运行 decay/merge（run_maintenance()）。返回 `{ok, data_root, collected, created, duplicates, skipped, errors, sources, state_path}`。`dry_run=True` 不写游标。
- `code/tools/nightly_brain.py::_run_social_maintenance` 改为调用 `run_social_ingest()`（保留 try/except，不阻塞睡前脑）；新增 `code/tools/social_daily.py` 调 `run_social_ingest()`、打印摘要、成功/部分失败返回 0（只有异常/致命失败返回 1，避免周期维护每 10 分钟重试模型缺省）；`code/tools/persona_daily.py` 的 `STEPS` 加入 `("social_daily.py", [])`（实际周期维护会执行）。
- 测试 `tests/test_social_ingest.py`：临时 data_root 建最小 SQLite 表 + 合成消息/文档；验证只读、过滤、批量上限、游标推进/失败不推进/幂等不重复提案、规则与假 LLM 合并、LLM 恶意候选被降级/拒绝、无 DB 不崩、nightly_brain._run_social_maintenance 与 persona_daily STEPS 接线（mock run_social_ingest / subprocess）、不触碰真实 data/。

## 6. 评审与验收口径（后续独立代理）

- 设计对照：对照设计 §7（声纹边界/默认关闭/告知/拒绝/不把声纹当安全认证/主人门不放宽/会话群组/新人物初识卡/自动更新需校准且同意）、§5（抽取仅提案/有游标/只读来源）、§6（人物志界面操作）、实现契约 §2/§5。
- 全场景真实测试：真实 ThreadingHTTPServer + 临时根走通人物志声纹 API/UI；真实 speaker_service 侧车（临时端口、临时数据根、真实 ONNX 模型可跑 `/embed`、`/diarize` 带 call_id 发 token，`/call/open`→`/call/utterance`→`/call/confirm`/`/call/end` 全链路；嵌入用真实模型或显式测试 embedding 注入验证业务分支）；插件 fake sidecar HTTP 真实跨进程转发；真实 SQLite 批量抽取 + 真实周期入口接线；负控（未开识人零写入、拒绝后零持久、无同意 enroll 被拒、未校准不确认、旁人门不放宽、向量不出现在响应/提示词/账本、测试不碰真实 data/）。

---

## 7. 复核后强化条款（2026-12-18 晚，独立评审修订）

实现与独立评审后，以下约束取代前文较弱表述：

- 侧车 HTTP 边界：所有 POST 必须 `Content-Type: application/json`；Host 必须为回环；带 Origin 时必须与回环 Host 同源，不返回 CORS 头。`/call/open` 的 `enabled/consent_policy` 请求体 override 生产默认拒绝（403 `E_OVERRIDE_FORBIDDEN`），仅显式测试环境变量 `LYSMOR_SPEAKER_ALLOW_OVERRIDES=1` 允许。
- 告知 `notice_ref` 每次 `/call/open` 唯一：sidecar 生成每会话 nonce，`notice_ref='call:'+call_id+':'+nonce`；`voice_settings.call_consent_policy(..., nonce=None)` 在 nonce 为空时保留旧格式兼容。同一 call_id 结束/淘汰/重启后重开会产生新 notice_ref 与新 consent；同注册表内结束后复用仍返回 409 `E_CALL_ID_REUSED`。
- 活动会话设置热同步：非 override 会话在 open/复用/diarize/utterance/confirm/reject/status 前重读 settings；`enabled=false` 或告知文本/版本变更即禁用会话（零 token、零写入）；`auto_update/scope` 变更同步到 `session.auto_update` 与 `policy.scope`，在途 update 任务在 `consider_update` 前再次检查，不允许关闭后新增模板版本。
- 同意撤销：CallVoiceSession 读取 custody 的 `consent.revoked`；撤销/无效缓存同意后 `effective_enabled=false`，`_ensure_consent` 抛错，不新建绕过。`consent` 被拒或在途 enroll 被 opt-out/isolated 时停止并清理已写人物/同意/声纹（保留最小墓碑，不保留 active 卡/模板），`_job_update/_job_observation` 同样受拒绝门约束。
- 数据根统一：所有 Python 入口（ledger、voiceprints、voice_settings、ingest、standalone_webchat、sidecar）同序 `LYSMOR_DATA_ROOT > LYSMOR_SOCIAL_ROOT > LYSMOR_DATA_DIR > FISH_DATA_ROOT`，剥离末尾 `state`（显式 data_root 不剥），不再跨根加载社交声纹；`_social_data_root()` 直接使用统一 DATA_ROOT。
- `/call/utterance` 成功响应必须含 `ok:true`，`E_UNKNOWN_TOKEN` 保持 `ok:false`；`/embed`、社交 `/diarize` 仅需模型与 speaker_lib，不依赖旧 `people/` 登记（`/verify` 仍要求 legacy owner 登记）。
- `ingest.run_social_ingest(dry_run=True)` 真只读：只把 `events.jsonl`/`snapshot.json` 复制到临时根执行预览（不含 voiceprints/*.npy、custody、settings、audio），真实根零写入；候选级非 SocialError 存储异常记入 `retryable_errors` 并令该来源 `ok=false`、游标不推进，重试时去重后补齐；确定性 SocialError 候选拒绝不无限阻塞来源。
- 校准 UI 与服务端一致：单文件 <=2MB、最多 24 份、原始总大小 <=11MB、估算请求体 <=15.5MB（服务端单次 16MB），超限前端提示并拒绝发送，提交前复检。

## 8. 2026-12-19 审计整改同步（E10 控制会话声纹门服务端化）

> 追加记录，不改写前文契约；最终实现与验收见 [audit-remediation-plan-2026-12-19.md](audit-remediation-plan-2026-12-19.md) §5、[IMPLEMENTATION-AUDIT.md](IMPLEMENTATION-AUDIT.md) §36。

- **信任边界**：`/voice/say` 控制会话分支不再读取客户端提交的 `owner`/`ownerScore`/`profileMatched`/`diarized`/`wakeWord`（或客户端 `speakerLabel` 自证）；客户端 `deliverText`/`evidenceFor` 只发送一次性 `voiceToken` 与片段上下文。服务端用活动通话 `callId` + `body.addressee.voiceToken` + 文本（+ 可选 `utteranceId`）调用侧车 `POST /call/utterance`（`speakerSidecarRequest` 2500ms 超时），结合侧车返回与**服务端** social 快照解析出的 owner id 判定。
- **证据映射（`call-hub.js: sidecarVoiceprintEvidence(result, ownerId)` → `controlVoiceprintDecision`）**：
  - 显式 `is_owner`/`isOwner`/`owner` 为真或 `label.kind==='owner'` → 主人放行（`voiceprint-owner`）。
  - `kind==='matched'` / `decision==='confirmed'|'matched'`：仅当 `person_id` 等于服务端 social 快照 owner_id 时放行主人；已确认但非 owner 或无法核对 owner_id → 按旁人拒绝（`other-speaker`）。
  - `provisional`/`acquaintance`/`other`/`other-speaker` 或显式非主人 → 旁人拒绝（`other-speaker`）。
  - `unknown`/`ambiguous`/`uncalibrated`/`opted_out`/`disabled` 等有声学拆分但未确认 → `diarized:true, profileMatched:false, ownerScore:null`，控制门拒绝为 `voiceprint-unknown`；不冒充主人，也不按“侧车不可用”放行。
  - 无 token / 无活动通话 / 侧车 500 或超时（不可用）→ 按无任何声学证据处理：沿用既有降级策略（默认放行并标 `voiceprint-unavailable-open, degraded:true`；`addressee.speaker.failCloseOnUnavailable=true` 时拒绝）。侧车明确拒绝一次性凭据（如 `E_UNKNOWN_TOKEN`，`unavailable:false`）视为未确认（`voiceprint-unknown`），不降级放行。文本称呼/唤醒词由服务端 `vocativeHit(text, wakeWords)` 判定，不取客户端布尔值。
- **挂断竞态与简报（`call-hub.js handleSay`）**：`sessionController.prompt` 传入 `AbortController.signal`（15s 超时）；`finishActive`/结束通话时 abort 在途 prompt 并标记 ended；投递前、prompt 返回后、catch 中均二次检查通话仍为同一活跃 call（`E_CALL_ENDED`，索引路由映射 409）。`originBriefSent` 仅在 prompt 成功且通话仍有效后置 true；prompt 失败（`E_PROMPT_FAILED`，502）或挂断后可重发来源简报。
- **残余风险**：真实 speaker_service 的 `/call/utterance` 响应目前无显式 `is_owner` 字段，真实 `matched` 判定依赖服务端可读取与侧车同一份 social snapshot 的 `owner_id`；若生产 `bridge.fishRuntimeDir` 与侧车数据根不一致或快照缺失，matched 会按旁人 fail-closed（拒绝而非误放行），上线前需确认两处数据根一致。既有唤醒词/称呼语义仍按原设计允许旁人称呼放行，不属于本次改动范围。
- **验证**：`tests/call-hub.test.mjs`（E10 `sidecarVoiceprintEvidence`、handleSay 取消/简报 3 组）、`tests/social-call-voice.test.mjs`（服务端核验、侧车不可用降级、E_UNKNOWN_TOKEN 三组）、`tests/voice-diarize.test.mjs`（客户端只提交证据引用）、`tests/call-tools.test.mjs` 等；全量结果见审计 §36。
