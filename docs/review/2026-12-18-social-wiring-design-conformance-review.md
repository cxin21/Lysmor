# 社交档案与关系网：本轮接线设计符合性独立评审（2026-12-18）
> **文档状态：review（审查/验收记录，非规范）** · 主题归口与最终状态见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)（首段为首轮不通过历史结论，最终以 R2/R3 复审与验收 PASS 为准）

- 评审角色：`wiring-reviewer`（独立评审，非本轮作者；只读生产代码，不改实现、不修改生产测试/合同）。
- 评审对象：2026-12-18 晚「社交未接线项全部接入」工作树，重点为 `voice_settings.py`、`http_api.py` 声纹路由、`standalone_webchat.py` 社交守卫/限流、`social.html/js/css`、`speaker_service.py` / `diarize_lib.py` / `call_voice_runtime.py`、插件 `src/index.js` / `src/client.js` / `src/turn/addressee.js` / `lib/`、`social/ingest.py`、`social/maintenance.py`、`social_daily.py`、`nightly_brain.py`、`persona_daily.py` 及新增测试。
- 对照文档：`docs/design-social-profiles-and-network-2026-12-18.md`（§1、§2、§3.4、§5、§6、§7、§9）、`docs/design-social-implementation-contract-2026-12-18.md`（§2、§4、§5）、`docs/design-social-wiring-contract-2026-12-18.md`（§0-§5），以及前序报告 `docs/review/2026-12-18-social-design-conformance-review.md` 的已知遗留。
- 约束执行：未执行 `git checkout/reset/clean/commit`；未启动/重启任何真实服务；未触碰真实 `data/` 的写入（仅用 `Test-Path` 检查生产声纹目录不存在，未读取真实声纹文件）；全部探针使用临时目录/临时端口/临时数据根；只写入了 `.out/social-wiring-review/` 与本报告。

## 最终结论

**需修复（不通过；阻塞验收）。**

共发现 **2 个 Blocker、3 个 High、6 个 Medium、1 个 Low**。虽然新增 Python 测试 43 项、全量社交 Python 测试 253 项、Node 社交/通话测试 33 项均通过，`src` 与 `lib` 49 个文件逐字节一致，但独立真实路径探针发现：侧车新写接口可被跨源网页无认证调用并绕过默认关闭/主人设置直接创建声纹；通话告知同意被主人撤销后当前会话仍可继续建档入库；真实侧车 `/call/utterance` 成功响应缺少 `ok:true`，导致插件把每一次成功都当作失败丢弃；拒绝时的在途异步任务仍会在拒绝后写入初识卡与声纹；以及根目录环境变量分裂、通话中关闭开关/撤销同意无效等控制失效。现有测试普遍使用 `ok:true` 的假侧车、只测首句拒绝、只断言游标文件不写，未覆盖这些真实路径。

## 逐项符合性表

| 审查项 | 结论 | 独立证据与说明 |
|---|---|---|
| 1. 声纹边界：默认关闭、settings 仅 owner API、未授权/未同意 enroll 拒绝、notice_ref 通话唯一、拒绝后零持久、自动更新门槛、向量/音频不入账本/快照/提示词/HTTP/日志 | **不符合（部分符合）** | 默认 `read_voice_settings` 为 `enabled:False`；真实 HTTP `/api/social/*` 的 Host/Origin/`X-Lysmor-Owner` 守卫有效；`voiceprints.custody.enroll` 对显式未同意仍拒绝；未校准 match 不确认、`consider_update` 仍要求校准与 person-level auto_update；真实 ONNX 探针未见向量/音频落盘泄漏。但 **B-1** 跨源无认证 `/call/open` 请求覆盖可绕过默认关闭与 settings 直接建档；**B-2** 撤销告知同意后会话仍生效并建档；**H-2** 在途拒绝仍写入；**H-3** 数据根分裂；**M-1/M-2** 关闭开关/复用 call_id 的同意边界失效。 |
| 2. 主人门不得放宽；社会结果只改显示；插件 `/voice/say` 先 `verifyCallOwner` 再 `controlVoiceprintDecision`；`src/lib` 同步 | **符合（门本身不放宽）**，但真实摘要回传**不符合** | `src/index.js:5443-5485` 先验证 owner token 再取声纹决定；社会结果只写 `ctrlRawAd.speakerLabel` 和 `out.social`（`5464-5471,5482,5517`），未改 `owner/profileMatched/wakeWord/ownerScore`；Node 假侧车测试证明旁人/未知/灰区不会被 social 放行（10/10 通过）；`src/lib` 49/49 文件零差异。但 **H-1** 真实侧车成功响应无 `ok:true`，插件 `speakerSidecarPost` 拒绝所有真实成功响应，`social` 摘要/本地标签实际永远不会生效。 |
| 3. 声纹 HTTP/UI 真接线；standalone 路由；body 放宽白名单/守卫；DOM 安全/XSS/无持久化；错误/未校准/禁用态；脱敏 | **基本符合；1 项 Low** | 实测既有真实 HTTP 测试 43 项通过：`enroll/match/bind/reject/calibrate/settings` 路由到真实 custody/HTTP handler；坏 WAV/缺同意/侧车 503 映射；设置/音频 body 16MB 仅三个白名单，其他社交 POST 1MB，伪造/负 Content-Length 拒绝，恶意 Origin/坏 Host/缺 owner 头 403 且无 ACAO；真实 urllib 调临时侧车 `/embed` + Bearer 验证。JS `node --check` 通过；全文件无 `innerHTML/outerHTML/insertAdjacentHTML/eval/localStorage/sessionStorage/indexedDB`，只用 `el()`/`textContent`/FileReader 内存数组；错误由 `doAction` 展示。**L-1** 校准 UI 可加入 24×2MB 样本但服务端 16MB 总 body 上限无前端总量校验；UI 测试仅静态字符串，未跑真实 DOM 交互。 |
| 4. 通话管线：真实 `/diarize` embedding → 一次性 token → `CallVoiceSession`；稳定群组、token TTL/容量/isolated、open/end/TTL、默认关闭、无音频落盘、`/call/utterance` 显式 embedding 仅本机/bearer、/diarize 无 embedding | **部分符合** | 真实 Python311 ONNX 探针：默认关闭时 `/diarize` 无 token 且临时根未写文件；启用后 `/embed` 返回 256 维向量且无写入；真实 `/diarize` 返回 speech 分段与 `voiceToken`、无 `embedding/quality` 键；两次 token `/call/utterance` 后 `/call/end` 在临时根产生 1 张初识卡、1 个 active 模板、1 个 `.npy` 且无任何音频文件；响应不含向量。token 为随机一次性、180s TTL、1024 容量、按 call_id 隔离（跨通话 token 返回 E_UNKNOWN_TOKEN 且不消耗）；注册表 128 会话/2h TTL，线程锁；结束幂等。**但**：**B-1** 默认关闭被 override 绕过；**H-1** 成功响应形状与插件不兼容；**H-2** 拒绝竞态；**B-2/M-1** 撤销/关闭无效；**M-6** `/embed` 强依赖旧 `people/` 登记；显式 embedding 接口在未设 token 时对任意本机调用者可写（同属 loopback 信任问题）。 |
| 5. 记忆抽取：只读源/过滤 active/非 sleep/空；只产生 proposed/agent；LLM 恶意输出降级；游标仅在 ok=True 推进；失败重试不丢且不重复；dry_run；nightly/persona_daily 真调度；原子状态/连接关闭 | **部分符合** | 临时 SQLite 探针确认只读连接、schema 空/缺失不崩、过滤空/非 active/sleep、只写 proposed；恶意 LLM 输出不会 confirmed/merge 执行（253 项测试含）；`maintenance_state.json` 用 mkstemp+fsync+os.replace，损坏回落零游标；`persona_daily.plan()` 实测可用步骤含 `social_daily.py`，`social_daily.py` 在临时根无模型/无数据库实际执行为 rc=0，源码仅 `fatal`/异常返回 1；`_run_social_ingest` 被 nightly best-effort 调用。但 **M-3** `dry_run=True` 仍写提案并 stale 软认识；**M-4** 候选级存储异常仍 `ok=True` 且游标前进，条目永久丢失；默认根之外的自定义 `LYSMOR_DATA_DIR` 还会使 `DATA_ROOT/../code/tools/persona_daily.py` 定位失败（见残余风险）。 |
| 6. 测试判别力（正负控、真实 HTTP/侧车/插件链路、防测桩自证、隐藏缺陷） | **不足** | 现有测试均为真实临时根，未见触碰真实 `data/`；但插件测试用假侧车始终返回 `ok:true`，侧车测试不检查成功响应 `ok`，导致 **H-1** 假绿；拒绝测试只测首句短语，未测在途任务；没有 Origin/CSRF/override 负控、撤销后会话、通话中关闭设置、call_id 结束再开、候选级异常、跨根模板隔离、完整浏览器 DOM 交互测试；`test_dry_run_does_not_write_cursors_or_state` 甚至把第二次真实运行的 `duplicates=1` 当作预期，固化了 dry_run 写提案的副作用。 |

## 发现清单

### B-1（Blocker，阻塞验收）侧车 call 写接口可被跨源、无 Bearer 的简单 POST 调用；请求体 override 绕过默认关闭与主人设置直接建档/写声纹

- **设计/契约条款**：设计 §7.1（声纹识人默认不开启，必须主人明确开启并告知；不得秘密采集）、§7.5（主人控制开关）、§9（通话识人默认关闭；未获授权不产生持久声纹）；接线契约 §0.2（开启必须经主人明示；默认关闭）、§1（settings.enabled 仅来自 settings/主人）、§2.2（`/call/open` 的测试 override 仅本机/受信接口）。前序评审 B-2/H-7 已确立「回环地址不是网页授权边界」。
- **位置**：`code/lab/voice/speaker_service.py:75-76,510-515,545-580`（Bearer 可选，默认空；POST 不检查 `Origin`/`Content-Type`，仅要求 path 在 `/verify|/diarize|/embed|/call/*` 内）；`code/lab/voice/call_voice_runtime.py:786-800`（`/call/open` 接受任意请求体的 `enabled`/`consent_policy` override）；`call_voice_runtime.py:194,406-451,637-696`（session 按 override 创建后 `/call/utterance` 接受显式 `embedding`/`speaker_cluster` 并排队持久化）。
- **真实复现**：`PYTHONIOENCODING=utf-8 py312 -X utf8 .out/social-wiring-review/probe_sidecar_csrf.py`（日志 `.out/social-wiring-review/logs/probe_sidecar_csrf.txt`，真实 `ThreadingHTTPServer`、临时数据根、无 Bearer、Origin `https://evil.example`、`Content-Type: text/plain`）：
  - `settings.json` 从未创建/`settings_enabled=false`。
  - `POST /call/open`（无 Authorization、恶意 Origin、text/plain）→ `200 {"ok":true,"enabled":true,"effective_enabled":true,"policy":{"notice_ref":"attacker-notice",...}}`。
  - 两次 `POST /call/utterance`（显式 `[1,0,0,0]`、`speaker_cluster=v1`、`duration_ms=1200`、`quality=0.9`、text 正常）→ 第 1 次 buffered、第 2 次 `enrollment_queued`；`POST /call/end` → `ended:true, cards=1, templates=1`。
  - 检查临时根：`persons_active=1`（`p_...`「初识的客人」provisional）、`template_count=1`、`active_templates=1`、`npy_count=1`、`events=["person.created"]`；`settings_enabled=false`。
- **问题**：默认关闭的 settings 与唯一主人开关完全被请求体覆盖；浏览器中任意网页可用 `fetch(..., {method:'POST',headers:{'Content-Type':'text/plain'},body:JSON})` 或表单/本地脚本向 `127.0.0.1:8765` 发简单 POST；即使不读响应也能触发写入。该路径不创建原始音频，但会在无主人明示、无告知的情况下创建人物卡与声纹 `.npy`，直接违反声纹隐私核心边界。`/embed` 同样可被跨源触发（不返回可读响应，但可耗推理资源）。
- **修复建议**：生产默认拒绝 HTTP 请求体进入 `enabled`/`consent_policy` override（仅进程内/显式环境变量测试开关可用，且不随默认服务启用）；`/call/*` 与 `/embed` 强制 Bearer（启动时要求非空随机 token，或插件宿主生成并注入），至少拒绝带跨源 `Origin`/非 JSON `Content-Type` 的请求（`application/json` 触发预检且不受简单表单 CSRF 影响），并校验收到的 `Origin` 仅为本机同源；关闭响应中避免泄露任何授权细节。补真实 HTTP 的恶意 Origin/text/plain/无 token 负控测试。

### B-2（Blocker，阻塞验收）撤销通话告知同意后，活动会话仍 `effective_enabled=true` 且可创建新初识人物与声纹模板

- **设计/契约条款**：设计 §7.1、§7.5（主人可撤销、关闭自动学习、彻底删除）、§9「未获授权参与者不产生持久声纹」；接线契约 §0.2（参与者拒绝/授权撤回后不落持久数据）。
- **位置**：`runtime/fish_runtime/lifekernel/social/call_voice_session.py:715-760`（`_globally_denied()` 只扫描 `consent.recorded` 中 `person_id=None` 的负面记录，完全不检查 `consent.revoked` 事件或当前同意状态）；`:762-811`（`_ensure_consent()` 先返回缓存 `self._consent_id`，不验证该 id 是否已撤销；即使未缓存也只用 `record_consent(event_id=...)` 重放旧事件）；`:1200-1211`（`_job_enroll` 只检查 `_policy_denied/_globally_denied`，不检查 `_ensure_consent()` 返回的同意是否有效）；`:1281-1296`（随后记录新的 person-level `in_call_notice` 同意并以新 consent_id 调用 `custody.enroll`）。
- **真实复现**：`PYTHONIOENCODING=utf-8 py312 -X utf8 .out/social-wiring-review/probe_revoke.py`（日志 `logs/probe_revoke.txt`，临时根）：
  - 开启设置并 `/call/open` 后先调用会话 `_ensure_consent()` 生成全局告知同意 `vc_a690...`；立即 `custody.revoke_consent(cid, by='owner')`，返回 `revoked=true`。
  - `session.effective_enabled` 仍为 **true**；随后同一会话两次合格 utterance：第 2 次 `enroll.status=queued`；`/call/end` 后 `template_count=1, active_template_count=1, persons_active=1`。
  - 临时根 consents：全局记录 `status=revoked, revoked=true`，同时新生成了 `person_id=p_42d... status=no_objection, revoked=false, method=in_call_notice, scope=[enroll]` 的 per-person 记录并成功建档。
- **问题**：主人通过人物志撤销同意或调用 `revoke_consent` 后，通信会话的授权检查不感知 `consent.revoked`；`_ensure_consent` 返回已撤销 ID 却被 `_job_enroll` 忽略，接着新写 person-level 告知同意（绕开已撤销的全局同意）并实际 enroll。即「撤销」在活动通话中完全不生效，且形成无有效授权的持续采集。
- **修复建议**：`_globally_denied`/`effective_enabled` 每次或通过版本/快照检查当前 notice 同意是否仍未被撤销（读 custody state 时检查 `revoked` 及对应 `consent.revoked` 事件；同时覆盖全局与 person-level）；`_ensure_consent` 返回前用 `_consent_authorizes`/明确状态校验，已撤销/过期/不匹配立即抛错或置 denied；`_job_enroll` 必须校验 `entry.opted_out/isolated` 和有效同意后才允许记录 person consent/创建模板，不得用新记录绕过已撤销的会话授权。补「通话中撤销 → 后续 utterance 零写入、status effective=false」回归。

### H-1（High，阻塞验收）真实侧车 `/call/utterance` 成功响应没有 `ok:true`，插件 `speakerSidecarPost` 将所有真实成功当作失败丢弃

- **设计/契约条款**：接线契约 §2.2（`/call/utterance` 返回脱敏结果，错误 `{ok:false,...}` 而成功应可被调用方消费）、§4（`/voice/say` 调侧车 `/call/utterance`，将返回的 `social` 附在响应；若 `ok` 且有 label 更新 `speakerLabel`）；设计 §7.2/§7.5（即时标签供通话使用）。
- **位置**：`code/lab/voice/call_voice_runtime.py:802-805`（`handle_call_post` 对 `/call/utterance` 返回 `sanitize_result(res)`，没有添加 `ok:true`）；`:1825-1830`（`CallVoiceSession.process_utterance` 初始结果无 `ok` 字段，成功返回只有 `accepted/reason/...`）；`dsh-plugin/lysmor-companion/src/index.js:606-613`（`speakerSidecarPost` 对所有路径硬性要求 `data.ok === true`，否则 `throw` 后返回 `null`）；`:5463-5471`（调用后必须 `socialRes && socialRes.ok === true` 才处理 label 与摘要）。
- **真实复现**：`py311 -X utf8 .out/social-wiring-review/probe_real_onnx.py`（日志 `logs/probe_real_onnx.txt`，真实 ONNX/临时端口/临时根）：真实 `/call/diarize` 发 token 后，`POST /call/utterance` 两次状态均为 200，但响应反序列化为 `"utterance": {"status":200,"ok":null,"reason":"ok",...}`（顶层实际无 `ok` 键）；会话最终 `cards=1,templates=1` 成功落库。
- **问题**：端到端真实路径上侧车已经执行持久化，但插件 `speakerSidecarPost` 在 `data.ok !== true` 时抛错并返回 `null`，且只记录 warn `[lysmor-social] 侧车 /call/utterance 调用失败：not_ok`。因此 `social` 摘要永远不会出现在 `/voice/say` 响应，`ctrlRawAd.speakerLabel` 永远不会被侧车确认的姓名/初识标签更新，违反本轮「社会结果附摘要/更新显示」的接线验收。插件现有测试的 fake sidecar 返回 `ok:true`（`tests/social-call-voice.test.mjs:362,426`），侧车 HTTP 测试只断言 accepted/qualified 而不检查 `ok:true`（`tests/test_social_voice_sidecar.py:869-877`），故全部假绿。
- **修复建议**：在侧车成功结果外包一层 `{"ok": True, ...res}`（错误 `E_UNKNOWN_TOKEN` 保持 `ok:false`），或在插件仅对 `/call/utterance` 按 `data.ok !== false && data.accepted !== undefined` 校验成功；最好两侧统一 `ok` 契约并加「真实侧车 shape 喂给插件 helper」的跨进程集成测试，断言成功响应含 `ok:true` 且 `social`/speakerLabel 真实更新。

### H-2（High，阻塞验收）参与者在在途 enroll 任务开始后说出拒绝短语/opt_out，拒绝后仍创建人物卡与声纹模板

- **设计/契约条款**：设计 §7.1「参与者可拒绝；拒绝者不建声纹模板，只保留本次会话的即时区分标记」、§7.3、§9；接线契约 §0.2「参与者可拒绝（拒绝后不落任何持久数据）」。
- **位置**：`runtime/fish_runtime/lifekernel/social/call_voice_session.py:1132-1140`（`_cancel_entry_jobs` 只把 `not job.get('running')` 的作业标 cancelled，已在执行的作业不能取消）；`:1006-1017`（worker 取出 job 后先设 `running=True` 再检查 cancelled）；`:1895-1913`（opt_out 分支只清缓冲、标 entry opted_out、取消未运行 job）；`:1200-1211`（`_job_enroll` 只查 policy/global denied，不检查 `entry.get('opted_out')`）；`:1238-1241,1281-1296`（随后仍 `create_person`、`record_consent`、`custody.enroll`）。
- **真实复现**：`PYTHONIOENCODING=utf-8 py312 -X utf8 .out/social-wiring-review/probe_core.py` 的 F3 段（日志 `logs/probe_core.txt`；临时根、`CallVoiceRegistry` 真实对象，包装 `store.create_person` 设 barrier 使 enroll job 已运行且尚未写卡）：
  - 两次合格 utterance `race-u1/u2`（同 cluster `v1`）→ 第 2 次 `enroll.status=queued, samples=2, required=2`；后台 job 进入 `create_person` 并阻塞（`enroll_job_entered_custody_create_person=true`）。
  - 在此期间第 3 次 utterance 文本 `别记我声音，我拒绝声纹` → 返回 `reason=opted_out, accepted=false, label.opted_out=true`；拒绝时点 `templates_before_refusal=0, templates_during_refusal=0`。
  - 放行 job 并 `/call/end` flush 后：`templates_after_flush=1, active_templates_after_flush=1, persons_active_after_flush=1, store_events_after=1`。即拒绝发生后，persistence 恰好在其后完成。
- **问题**：拒绝是最高保护动作，但只取消了排队中作业，未阻止已经进入 `_job_enroll` 的任务。因为 `_job_enroll` 在 create_person 之后、记录 consent/enroll 前后都不检查 `entry.opted_out`（也不做二次 `_globally_denied` 检查），拒绝者最终获得初识人物卡与 active 声纹模板，且拒绝响应还自称 `opted_out=true`，造成隐私承诺与实际磁盘结果直接矛盾。
- **修复建议**：作业函数在任何写入前及每次临界写入前检查 `entry.opted_out`/`isolated`（以及当前全局授权）；为每个 cluster 维护拒绝 generation/cancel token，running job 在 `create_person` 前、`record_consent` 前、`custody.enroll` 前都重新检查，若已拒绝则丢弃并清理临时状态；更稳妥是把 create_person+consent+enroll 放入受 session 锁保护的原子事务/两阶段提交，或在拒绝时撤销/删除该通话内为同 cluster 已写的初识卡与模板（保留最小审计）。补「在途 job barrier + opt-out → 零新增人物/模板」负控测试。

### H-3（High，阻塞验收）数据根环境变量解析在侧车与核心/HTTP/ingest 间分裂；`LYSMOR_DATA_ROOT` 下主人设置与侧车实际读取的 settings 不是同一份

- **设计/契约条款**：接线契约 §2.2「数据根解析与 `voiceprints._resolve_data_root` 一致（优先 `LYSMOR_DATA_ROOT`/...）」、§3 `_embed` 数据根、§5 读取 `<data_root>`；实现契约 §1 数据根解析；接线契约 §0.5 临时根须使 store/custody/settings 一致。
- **位置**：`code/lab/voice/call_voice_runtime.py:121-135`（依次优先 `LYSMOR_DATA_ROOT`→`LYSMOR_SOCIAL_ROOT`→`LYSMOR_DATA_DIR`→`FISH_DATA_ROOT`，并剥离末尾 `state`）；`runtime/fish_runtime/lifekernel/social/ledger.py:35-48` 与 `voiceprints.py:237-252`（只认 `LYSMOR_DATA_DIR`/`FISH_DATA_ROOT`，完全忽略 `LYSMOR_DATA_ROOT`/`LYSMOR_SOCIAL_ROOT`）；`standalone_webchat.py:59-68` 同样只认 `LYSMOR_DATA_DIR`/`FISH_DATA_ROOT`；`http_api.py:1183-1208,1638-1910` 用 `DATA_ROOT`/ledger 根；`ingest.py:608-609` 用 `resolve_data_root`。
- **真实复现**：`PYTHONIOENCODING=utf-8 py312 -X utf8 .out/social-wiring-review/probe_core.py` 的 F1 段（日志 `logs/probe_core.txt`，两个临时目录 A/B）：仅设 `LYSMOR_DATA_ROOT=A`、`LYSMOR_DATA_DIR=B`，通过 `voice_settings.write_voice_settings(None, {"enabled":true})`（即正常核心 API 路径）写设置 → `ui_root=B, settings_file=B/.../settings.json, ui_enabled=true`；`ledger.resolve_data_root()=B`；侧车 `cvr.resolve_data_root()=A`；`CallVoiceRegistry(root=None).open_call('call-root-test')` → `sidecar_enabled=false, sidecar_effective=false, split=true`。
- **问题**：设置 UI/HTTP、人物卡、custody 与 ingest 写在 B，而侧车读取 A 并以 A 为根写声纹/同意；主人开启功能在实际通话中无效；反向若 A 有旧 settings.enabled=true，则主人在 B 关闭也无法停止侧车。也会让语音模板与档案分叉，违反「唯一事实源/声纹只在一个保管区」。这不是测试专用问题：文档与探针都使用 `LYSMOR_DATA_ROOT`，而真实 webchat/ingest 不识别它。
- **修复建议**：统一一个 `resolve_data_root`（建议放 `social/ledger.py` 或共享模块），所有 Python 入口与侧车调用同一优先级和 `state` 剥离规则；`standalone_webchat` 的 DATA_ROOT 也应同步支持 `LYSMOR_DATA_ROOT/LYSMOR_SOCIAL_ROOT`；侧车 `CallVoiceRegistry` 显式传入已解析 root，禁止各组件重复推导；补「仅 LYSMOR_DATA_ROOT 下 UI 设置→sidecar open 生效」「仅 LYSMOR_DATA_DIR 下两者一致」集成测试。

### M-1（Medium，阻塞项修复前建议修）通话进行中关闭识人开关对已打开会话无效，仍签发 token 并创建新模板

- **设计/契约条款**：设计 §7.1（默认关闭/主人明示开启）、§7.5（主人可关闭全屋/某人自动学习，控制权在主人）；接线契约 §1/§2.2（`/call/open` 读 settings.enabled）。
- **位置**：`code/lab/voice/call_voice_runtime.py:406-451`（`open_call` 对已存在 call_id 在 411-414 直接返回旧 rec，不再读取 settings；`enabled` 只在 session 创建时决定）；`:571-586`（`augment_diarize_segments` 只检查 `session.effective_enabled`，不重新读 settings）；`call_voice_session.py:696-714`（effective_enabled 只依赖创建时 enabled/policy/global denied）。
- **真实复现**：`probe_core.py` F14（`logs/probe_core.txt`）：设置 enabled=true 并 `open_call('live-call')` 后，通过 `write_voice_settings(td, {'enabled': False})` 将开关关闭（`settings_enabled_now=false`），`open_call('live-call')` 返回同一 session 且 `session_effective_enabled_after_disable=true`；`augment_diarize_segments` 两次仍签发 token；两次 token utterance 后 `/call/end` → `template_count_after_disable=1, persons_active=1`。
- **问题**：主人中途关闭功能/退出误开后，已打开通话继续识别沉淀至通话结束（最长 2h TTL），与「默认关闭、主人可关闭」直观控制权相冲突。
- **修复建议**：在 `augment_diarize_segments`/`utterance`（或 session 定时检查）重新读取当前 settings 的 enabled/scope 并与创建时授权比较，关闭即让 `effective_enabled=false` 并停止签发/写入；对已有会话在 owner 更新 settings 时也可主动关闭匹配 call_id 或广播 generation；补关闭后 token/utterance 零新增测试。

### M-2（Medium，不单独阻塞但验收前应修）同一 call_id 结束后可再次 `/call/open`，复用已结束通话的告知同意记录（notice_ref/session_id 相同）

- **设计/契约条款**：接线契约 §1「`notice_ref` 每次通话唯一，禁止跨通话复用」、§0.2（通话级告知每次均需覆盖本次通话）、设计 §7.1（告知每次互动参与者）。
- **位置**：`code/lab/voice/call_voice_runtime.py:406-451`（`/call/end` 在 744-759 移除 rec，之后相同 call_id 重新创建新 session；无已结束墓碑/拒绝重用）；`call_voice_session.py:790-805`（`_ensure_consent` 用 `[session_id, method, notice_ref, notice_version, scope]` 的 sha1 作为固定 `event_id`；`session_id=call_id`，`notice_ref='call:'+call_id`）；`voiceprints.py:1432-1436`（相同 `event_id` 直接返回既有 consent，不新增事件，也不比较 notice_text/时间）。
- **真实复现**：`probe_core.py` F11（`logs/probe_core.txt`）：启用设置、写入 `NOTICE ONE` 后 `open/reuse-cid` + 两次合格 utterance + end，产生 1 条全局 notice consent；将 settings.notice_text 改为 `NOTICE TWO CHANGED` 后再次 `open('reuse-cid')`（同 call_id），`notice_ref` 仍 `call:reuse-cid`，调用新会话 `_ensure_consent()`（`_job_consent/_job_enroll` 实际调用的同一函数）返回旧 consent id `vc_...`，全局 notice consent 数仍为 **1**；对照全新 `fresh-cid` 调用 `_ensure_consent()` 产生第 2 条记录（`fresh_consent_added=true`）。
- **问题**：只要同一 `call_id` 在 end 后被再次使用（调用方/脚本/重启后可自行传 id），新通话会直接复用旧通话的同意记录和旧 `notice_ref`，且通知文本变更不改变 event_id；新通话不产生新的告知同意证据。虽然插件正常情况下生成随机 `call-<uuid>`，但侧车 API 无防重用，违反契约「禁止跨通话复用」。
- **修复建议**：在注册表保留短期 ended call_id 墓碑并拒绝再次 open（或强制生成新的内部 session UUID，使 notice_ref 绑定到每次 open 的唯一 session，而非仅可复用的外部 call_id）；`_ensure_consent` 的 event_id/seed 至少包含 `notice_text` 与生成时间/唯一 session nonce，并在复用前验证既有 consent 的 session/notice 版本仍匹配当前策略；补同 call_id end 后 reopen 必须产生新 consent 或返回错误测试。

### M-3（Medium，不单独阻塞但语义危险）`run_social_ingest(..., dry_run=True)` 仍写提案并执行 decay/stale，只有游标/状态文件不写

- **设计/契约条款**：接线契约 §5 第 4 点原文仅写 `dry_run=True 不写游标`，但 CLI 暴露 `--dry-run`、函数名为 dry_run，用户/运维预期是不产生任何持久副作用；维护只能提出候选、不自动确认/合并（本项是写账本与 stale，不涉及确认，但同样持久）。
- **位置**：`runtime/fish_runtime/lifekernel/social/ingest.py:626-633`（无论 dry_run 均调用 `run_maintenance` 并传 extractor）；`:785-829`（只把 state 写入放在 `if not dry_run:`；提案已在 maintenance 中写入）；`social/maintenance.py:1171-1219`（`run_maintenance` 调 `extract_proposals` 直接 `store.propose_*`，随后 `suggest_merges` 和 `decay_and_stale(store, now=now)` 默认 `dry_run=False`）。
- **真实复现**：`probe_ingest.py` 的 F6 段（`logs/probe_ingest.txt`，临时根；SQLite 对话一条「我朋友叫小雅」+ 一条 2020 年 learned impression claim）：`dry_run=True` 返回 `dry_run:true, result_ok:true, reported_created:1, state_file_written:false`，但 `events.jsonl` 事件从 `person.created, claim.recorded` 变为追加 `person.proposed, claim.staled`（`new_events=2`），`pending_proposals_after=1`，旧 claim `status=stale`，`decay.staled_count=1`。紧接着真实运行返回 `created:0, duplicates:1`（同一提案被 dry-run 先落库）。
- **问题/严重度**：字面仅违反 `--dry-run` 的常规语义而非接线契约显式「不写游标」句；但实际会永久新增主人待审议提案、把有效 learned 软认识标 stale，且调用方以为只是预览，属 **Medium** 运维/数据安全风险（不会改 confirmed 或合并，暂不升 Blocker/High）。现有测试 `tests/test_social_ingest.py:508-525` 反而断言第二次真实运行 `duplicates=1`，把副作用固化为预期。
- **修复建议**：让 dry_run 贯穿维护链（`extract_proposals` 增加预览模式不调用 store 写入；`decay_and_stale(store, dry_run=True)`；跳过/模拟 `suggest_merges` 写入），返回 would-create/would-stale 列表；或明确改名并禁止 agent/CLI 使用会误导的 `--dry-run`；更新测试断言 dry_run 后 events/snapshot 字节不变、真实运行首次才 created=1。

### M-4（Medium，不单独阻塞但验收前应修）候选级存储/写入异常被吞后 extract 仍 `ok=True`，游标前进导致该来源条目永久丢失不重试

- **设计/契约条款**：接线契约 §5「游标只在 extract ok=True 推进、失败重试不重复提案」「任一步失败记录 errors 且 ok=False」；设计 §5.1/§5.2（记忆证据持续可抽取，不丢信息）。
- **位置**：`runtime/fish_runtime/lifekernel/social/maintenance.py:670-678`（逐候选捕获 `AuthorityError`/`SocialError`/任意 `Exception` 仅 append `errors`，注释明确 `Candidate-level rejection is not a fatal extraction failure; keep ok true`，即使异常来自存储写入而非恶意输入）；`ingest.py:694-703`（`src_ok = bool(counts['ok'])` 为真即把 `scanned[src]` 写入新游标）；`ingest.py:744-756`（`overall_ok` 只看 maintenance_result.ok/errors 与 sources_out.ok，不因 `total_errors>0` 置 False）。
- **真实复现**：`probe_ingest.py` 的 F5 段（`logs/probe_ingest.txt`；临时根；在首次 `run_social_ingest` 期间让 `SocialStore.propose_person` 抛 `RuntimeError('simulated transient store write failure')` 模拟临时磁盘/锁错误，再恢复）：首次返回 `ok=true, errors=1, error_details=[{stage:'candidate', error:'RuntimeError: simulated transient store write failure'}]`，`dialogue.advanced=true, cursor_after=1`，持久化 `cursors.dialogue=1`，`pending_proposals_after_failure=0`；恢复后重试返回 `collected=0, created=0, proposals_after_retry=0`，该「小雅」候选永久丢失。
- **问题**：恶意候选/格式拒绝应跳过并可推进，但真实存储/IO 写入失败与恶意输出共用同一 catch 且 summary.ok 保持 True，导致运维只看到 `ok:true` + `errors:1`，游标却越过失败条目；重试也不会再读该消息。`social_daily` 也会返回 0（按部分失败设计），进一步掩盖数据丢失。
- **修复建议**：把「可疑候选拒绝（Authority/Validation 等不可重试）」与「存储/IO/系统级异常（可重试）」分流；后者记录 `ok=False` 并让该来源不推进游标（或按 item 粒度水位，仅推进到失败条目前）；仅对确定性拒绝/重复保持 ok=True；补「候选级存储异常 → 游标不前进 → 重试成功创建且不重复」测试。

### M-5（Medium，验收前建议修）侧车 `_load_profiles` 无视当前数据根隔离，始终额外加载仓库 data/ 与 runtime 下的生产声纹

- **设计/契约条款**：接线契约 §2.2（数据根解析一致；测试临时根需使 store/custody/settings 一致）、§0.5（测试绝不触碰真实 data/）、设计 §3.4（声纹是受保护独立附件，检索索引按部署隔离）、§7.2（同模型/信道模板匹配）。
- **位置**：`code/lab/voice/speaker_service.py:173-199`（`_social_candidate_roots` 在 `call_voice_runtime.resolve_data_root()` 和所有环境变量之后，固定追加 `<repo>/data` 与 `<repo>/runtime/fish_runtime`）；`:202-217`（`_load_profiles` 遍历全部候选根，只要某根存在 `voiceprints/custody.jsonl` 或 `snapshot.json` 就加入）；`:258-310`（逐根加载 active 模板与向量，不区分当前显式 root）。
- **真实复现**：`PYTHONIOENCODING=utf-8 py312 -X utf8 .out/social-wiring-review/probe_cross_root_profiles.py`（日志 `logs/probe_cross_root_profiles.txt`）：将 sidecar 源码复制到隔离目录 `.../fake_repo/code/lab/voice/`（HERE 指向 fake repo），设 `LYSMOR_DATA_ROOT=LYSMOR_DATA_DIR=临时 env root`，只在 env root 放模板 `p_env_only`，只在 fake repo `data/` 放另一模板 `p_fake_prod`；`_social_candidate_roots()` 返回 `[env_root, fake_repo/data, fake_repo/runtime/fish_runtime]`；`_load_profiles()` 同时加载 `p_env_only` 与 `p_fake_prod`（`leaked_fake_production_profile=true`）。
- **问题**：在开发/测试/多租户/独立实例使用临时根启动侧车时，只要同机生产 `data/state/social/voiceprints/custody.jsonl` 存在，侧车 `/diarize` 会读取生产模板并把生产人物 ID/姓名（snapshot 有名字时）回显给临时根调用方；测试隔离、数据最小化与「声纹只在当前保管区」均被破坏。当前真实 `data/state/social/voiceprints` 尚不存在，属潜在但已证实的隔离缺陷。
- **修复建议**：根解析统一后只加载当前确定的 data root 的社交保管区；如确需兼容旧 `runtime/fish_runtime` 或部署迁移，必须显式 opt-in/配置列表且不得在测试/显式 root 模式自动追加；legacy people/ 也应仅在明确启用 legacy 导入时读取；缓存 key 包含 active root 集合；补「env 临时根 + fake repo 另一份模板 → 只加载临时根」负控。

### M-6（Medium，后续退役旧登记前必修）新 `/embed` 与 `/diarize` 可用性强绑定旧 `code/lab/voice/people/voices.npz` + `people.json` 主人登记，旧目录退役后本轮新增声纹登记/试认/校准全部不可用

- **设计/契约条款**：设计 §7.4「当前 people/ 登记只作导入来源随后退役，新增多模板/开放集/校准/删除归唯一社交状态模块」；接线契约 §2.1 `/embed` 使用已加载 WeSpeaker encoder、失败 E_SPEAKER_UNAVAILABLE（不应以旧 owner 登记为前提）。
- **位置**：`code/lab/voice/speaker_service.py:115-147`（`_check_available` 在检查模型后强制要求 `NPZ_PATH`、`PEOPLE_JSON_PATH` 存在且含 owner，否则 `no_enrollment/no_owner_enrollment`）；`:371-374`（`_embed_payload` 先调 `_check_available`）；`:401-403`（`_diarize_payload` 同样）；`social/http_api.py:846-903,1711-1897`（enroll/match/calibrate 全部依赖 `/embed`）；`:1730-1751,1779-1786`。
- **验证**：Python311 临时子进程把 `speaker_service.NPZ_PATH/PEOPLE_JSON_PATH` 指向不存在临时路径后调用 `_check_available()`：`model_exists=True`，返回 `{'available': False, 'reason': 'no_enrollment'}`（未写磁盘）。当前工作树 `code/lab/voice/people/{voices.npz,people.json}` 恰好存在，所以本地可用；`git ls-files` 显示这些资产未被版本跟踪，属部署方自备旧登记。
- **问题**：本轮新声纹功能把「旧主人登记」作为 encoder 加载闸门；按设计清理/迁移旧目录或新部署未登记旧 people/ 时，人物志的登记/试认/校准与侧车 `/embed` 全部 503/不可用，且与社交 custody 的同意/模板体系分离。
- **修复建议**：把 encoder 可用性（model + 依赖加载）与 legacy `/verify` 的主人登记校验拆开；`/embed` 与社交用 `/diarize` 只需要 encoder，`/verify` 再检查 legacy owners；`_check_available` 分 `model_available` 与 `legacy_verify_available`；补无 `people/` 但模型存在时 `/embed` 与社交 enroll/match/calibrate 可用的测试。

### L-1（Low，不阻塞验收）校准 UI 的单文件 2MB × 24 上限与服务端 16MB 总 body 上限不一致，合法多身份大样本会在前端无提示地 413

- **设计/契约条款**：接线契约 §3 calibrate `samples 1..24`，每个音频 `<=2MB`；§3 末尾 standalone 校准 POST 允许 `<=16MB`；UI 应展示可理解错误并完成真实多身份校准。
- **位置**：`runtime/fish_runtime/lifekernel/standalone_static/social.js:1374-1384`（仅校验单文件 `file.size <= 2*1024*1024`、扩展名/MIME）；`:1705-1722`（最多加入 24 份，未校验总大小）；`:1732-1749`（一次性 JSON 发送所有 base64 data URL）；`standalone_webchat.py:2408-2425`（`/api/social/voiceprints/calibrate` 总 body 上限 16MB）；`social/http_api.py:1816-1818`（samples 1..24）。
- **计算/复现说明**：2MB WAV 的 base64 约 2.67MB（加 data URL 前缀/JSON 字段），6 份 2MB 样本已约 16.8MB > 16MB；24 份上限约 67MB。UI 不显示总负载，提交后 standalone 返回 413 `{error:'request_too_large'}`，`api()` 抛出“request_too_large”，用户需手动删样本且无容量提示。此项为静态可复现的上下限不一致（未单独发送 16MB 负载以省资源）。
- **修复建议**：前端记录并显示 base64/原始总大小，按服务端 16MB 限制提前阻止并说明「总音频原始大小需约 <=11MB」，或服务端放宽校准总上限/改为分次上传样本标识；补前端拒绝超总量与后端 413 一致测试。

## 已独立核对符合的关键点（补充正向证据）

1. **HTTP 守卫与限流（合法 webchat 路径）**：`py312 -m unittest tests.test_social_voice_http_ui` 中 `test_owner_guard_origin_host_and_body_limits` 等 43 项全通过；真实 `ThreadingHTTPServer` 验证恶意 Origin GET/POST、坏 Host、缺/错 `X-Lysmor-Owner` 均 403 且无 ACAO/写入；同源 + `X-Lysmor-Owner:1` 成功；设置/同意/people 等非音频社交 POST 1MB 超限 413 且设置未落盘；音频三端点 16MB 接受 >1MB 音频；负/伪造 Content-Length 400/413。`_SOCIAL_AUDIO_POST_PATHS` 只有 enroll/match/calibrate（含尾斜杠归一化），其他路径仍 1MB，无路径绕过。
2. **声纹 HTTP API/校验/脱敏**：`enroll/match/bind/reject/calibrate/settings` 在 `http_api.py` 中逐条实现并真实调用 custody；缺同意 403 `consent_denied`、坏 WAV/base64 400、侧车 503 映射 `speaker_unavailable`、scrub 后响应不含 `embedding/vector/path`；未校准 match 返回 `uncalibrated`；校准要求 ≥2 身份/版本一致，`calibrate` 写安全摘要；真实 urllib 调临时侧车 `/embed` 验证 Bearer 和 channel。
3. **前端安全**：`social.js` 语法检查退出 0；全文无 `innerHTML/outerHTML/insertAdjacentHTML/document.write/eval/new Function`、无 `localStorage/sessionStorage/indexedDB/caches`、无外链 http(s)；仅用 `el()`/`textContent` 和 `FileReader.readAsDataURL`；校准样本只存 `state.calibSamples` 内存数组；声音按钮绑定/控件 id/提示词齐全（静态测试 + 代码审查）。
4. **主人门**：插件 `/voice/say` 控制分支先 `callHub.verifyCallOwner`（`src/index.js:5443-5447`），再等待侧车社会结果仅更新 `ctrlRawAd.speakerLabel`（`5468`）与 `ctrlSocial` 摘要（`5469-5470`），之后用原 `ctrlRawAd` 调 `controlVoiceprintDecision`（`5476`）；社会结果没有改写 `owner/profileMatched/wakeWord/ownerScore`。`controlVoiceprintDecision` 中旁人/未知/灰区仍返回 drop（`src/call-hub.js:84-114`）；`social-call-voice.test.mjs` 的旁人/未知/唤醒/超时/无 token 负控 10/10 通过。`src` 与 `lib` 49 文件逐字节一致。
5. **通话/侧车业务链（除缺陷外）**：`CallVoiceRegistry` 有 RLock；每 call 群组原型不跨 call 共享；token 一次性、180s TTL、容量 1024、按 call_id 匹配，错 call 返回 `E_UNKNOWN_TOKEN` 且不消耗原 call token；每会话最多 128 call/2h TTL 清理并 flush；open 对活动同 call_id 幂等；end 对未知 call_id 幂等返回 `ended:false`。真实 ONNX 探针（Python311，临时端口/根）：默认关闭 `/diarize` 无 token 无写入；启用后 `/diarize` 响应无 `embedding/quality`、签发 `voiceToken`；2 次 utterance→end 在临时根生成 1 个 `.npy`/1 张初识卡/1 active 模板且 `audio_files_in_data_root=[]`，`/diarize` 与 `/call/utterance` 响应无 embedding。payload 脱敏递归删除 `embedding/vector/path/audio/*npy` 键。
6. **通知/同意正向**：`voice_settings.read_voice_settings` 缺省 disabled、损坏文件回落缺省并忽略未知键；`write_voice_settings` 校验类型/长度/scope 白名单，`auto_update` 与 scope 联动，原子替换写；`call_consent_policy` 生成 `call:<call_id>`、scope 含 enroll（及 auto_update when enabled）。`voiceprints.record_consent` 对全局 notice 拒绝撤销既有全局 notice/派生 notice method 同意；未校准 `match` 不确认、`consider_update` 需 calibrated confirmed + auto_update scope + 质量/一致性；既有 253 项社交测试全通过。
7. **ingest/调度正向**：`ingest._readonly_connect` 用 `file:...?mode=ro` + `uri=True`，DB 不存在/缺表返回空不抛；只接受 role in user/assistant；空文本/非 active/sleep 过滤；item 证据只允许本次提供 id；LLM 输出只当候选并被 `extract_proposals` 强制 writer=agent/layer=proposed；非法/非 JSON LLM 文本回落 `None` 并用规则抽取；`maintenance_state.json` 原子写、schema/损坏回落；`social_daily.py` 默认/部分失败返回 0、异常/fatal 返回 1；`persona_daily.plan()` 实测 runnable 含 `social_daily.py`；`social_daily.py` 在临时空根实际跑 rc=0；nightly `_run_social_maintenance` try/except 返回结果不抛。

## 测试判别力与盲区（为什么现有绿测试未抓到）

1. **假侧车契约与真侧车不一致**：`tests/social-call-voice.test.mjs:362,426` 的 fake `/call/utterance` 返回 `ok:true`，真实侧车不返回；`tests/test_social_voice_sidecar.py:869-877` 只断言 `accepted/qualified` 不检查 `ok`；因此 H-1 完全漏测。
2. **拒绝测试只测首句/新 cluster**：`test_social_voice_sidecar.py:425-465` 在每个 cluster 第一句就说拒绝短语，没有先 buffered/enroll 在途再拒绝的用例；因此 H-2 漏测。
3. **同意撤销没有活动会话用例**：现有测试覆盖全局 denied 记录撤销旧 notice（M-8 回归），但未覆盖 owner `revoke_consent` 后 `effective_enabled`/`_job_enroll` 行为；B-2 漏测。
4. **测试接受 override 与多候选根**：`test_social_voice_sidecar.py:407-422` 断言 HTTP/函数层 override 可绕过无 settings 生效，并只比较两个不同 call_id 的 notice_ref 不同；未测恶意 Origin/非 JSON/无 token 的真实 HTTP 请求（B-1），未测同 call_id end 后 reopen（M-2），`test_data_root_resolution_env_and_state_suffix` 断言 sidecar 候选根包含 repo data（M-5 的副作用被当作预期）。
5. **dry_run 测试固化副作用**：`test_social_ingest.py:508-525` 只检查 state 文件不存在、第二次运行 collected=1/duplicates=1；`duplicates=1` 正说明首次 dry_run 已写提案，却未断言 events/snapshot 不变（M-3）。
6. **失败测试只覆盖 extractor 整体失败**：`test_extract_failure_keeps_that_source_cursor_and_retry_succeeds` 让 extractor 返回整体 ok=False，不覆盖单候选 `store.propose_*` 抛错的路径（M-4）。
7. **UI 测试仅静态字符串/ID 断言**：`test_social_voice_http_ui.py:1055-1162` 未在真实 DOM/浏览器执行表单交互（如校准总大小、未选人物/文件、错误态清除、切换人物），L-1 及潜在运行时交互问题无自动化判别力；不过本轮源码检查未发现直接 XSS/持久化违规。
8. **调度测试全部 mock**：`test_social_ingest.py:615-714` mock `run_social_ingest`/`subprocess.run`，没有执行真实 `standalone_webchat._run_maintenance('nightly')` 路径；默认 DATA_ROOT 下路径逻辑可静态确认可用，但自定义 `LYSMOR_DATA_DIR` 的脚本定位问题不会被测到。

## 残余风险与未计入本轮阻塞的限制（如实区分）

- **自定义数据根的周期维护脚本定位（既有问题）**：`standalone_webchat.py:1738` 用 `os.path.join(DATA_ROOT, '..', 'code', 'tools', 'persona_daily.py')`。默认 `DATA_ROOT=<repo>/data` 时正确；若部署显式把 `LYSMOR_DATA_DIR`/`FISH_DATA_ROOT` 指向仓库外临时/自定义目录，则 `persona_daily.py` 找不到，`_run_maintenance('nightly')` 返回缺失、social_daily 不执行（本机默认根路径存在且 `persona_daily.plan()` 正常；该缺陷并非本轮引入，但影响「任意数据根」的接线保证）。建议改用 `ROOT/code/tools/persona_daily.py` 或绝对代码根。
- **显式 embedding `/call/utterance` 的测试/联调面**：在未配置 Bearer 的默认本机侧车中，任何本机进程（以及经 B-1 的跨源网页）均可提交显式 `embedding`/`speaker_cluster` 并驱动持久化；契约承认 loopback 信任且允许测试注入，但生产应像 `/embed` 一样由不可由浏览器轻易命中的认证/环境门限保护。
- **旧 `people/` 资产未跟踪**：本轮验证使用本机已有 `code/lab/voice/models` + `people/`；新部署/退役旧目录会触发 M-6。原设计已注明需按许可部署模型/旧登记。
- **原始审计账本 PII**：前序报告已记录 `events.jsonl`/`custody.jsonl` 保留历史 PII/同意 evidence 的不可变审计面，本轮未改变；读 API 仍经脱敏。
- **真实声纹校准准确率**：本轮只验证合成音频与逻辑门限；生产阈值必须由主人授权真实多身份样本校准，未校准环境自动学习 fail-closed 属设计预期。

## 实跑命令与探针/日志清单

- 新专项测试：`py312 -m unittest tests.test_social_voice_http_ui tests.test_social_voice_sidecar tests.test_social_ingest` → **Ran 43 tests in 8.097s — OK**。
- 全量社交 Python 测试：`py312 -m unittest discover -s tests -p 'test_social_*.py'` → **Ran 253 tests in 33.832s — OK**。
- Node：`node --test dsh-plugin/lysmor-companion/tests/social-call-voice.test.mjs` → **10 pass / 0 fail**；`node --test dsh-plugin/lysmor-companion/tests/social-*.test.mjs` → **33 pass / 0 fail**。
- 构建同步：独立遍历 `src`/`lib` 49 对文件逐字节比较 → **SRC_FILES 49 LIB_FILES 49 DIFFS []**。
- 前端语法：`node --check runtime/fish_runtime/lifekernel/standalone_static/social.js` → `exit=0`。
- 调度：`py312 -X utf8 -c "import persona_daily as p; print([n for n,a in p.plan()[0]])"` → 含 `social_daily.py`；`social_daily.py` 临时空数据根真实运行 → `rc=0, ok=true, errors=0`。
- 独立探针（均在 `.out/social-wiring-review/`，日志在 `.out/social-wiring-review/logs/`，全部退出 0）：
  - `probe_core.py` → `probe_core.txt`：F1 根环境分裂（H-3）、F3 在途拒绝后仍写（H-2）、F11 同 call_id 复用告知同意（M-2）、F14 通话中关闭开关无效（M-1）。
  - `probe_sidecar_csrf.py` → `probe_sidecar_csrf.txt`：恶意 Origin + text/plain + 无 token → `/call/open` override enabled → `/call/utterance` → `/call/end` 写入人物/模板/.npy（B-1）。
  - `probe_revoke.py` → `probe_revoke.txt`：owner 撤销全局 notice consent 后 `effective_enabled` 仍 true、仍创建新人物/模板（B-2）。
  - `probe_real_onnx.py` → `probe_real_onnx.txt`（Python311/真实 ONNX/临时端口/根）：默认关闭无写入；真实 `/embed`、`/diarize`→`voiceToken`→`/call/utterance`→`/call/end` 产生 1 卡 1 模板 1 `.npy` 无音频；同时暴露成功响应 `ok=null`（H-1）。
  - `probe_ingest.py` → `probe_ingest.txt`：dry_run 写提案+stale（M-3）；候选级存储异常 ok=True 游标前进丢候选（M-4）。
  - `probe_cross_root_profiles.py` → `probe_cross_root_profiles.txt`：显式临时根仍加载 fake repo `data/` 另一份声纹模板（M-5）。
  - 另以 Python311 临时子进程在模型存在、旧 people 路径不存在的条件下调用 `speaker_service._check_available()` → `{'available': False, 'reason': 'no_enrollment'}`（M-6）。

## 是否需返工

**需要返工（首轮结论，已由下方复审章节更新）。** 至少在修复 B-1、B-2、H-1、H-2、H-3 后复审；建议同轮修复 M-1、M-2、M-3、M-4、M-5、M-6 并补相应正负控集成测试。当前不应以 253+43+33 项绿测试或 `lib` 同步作为验收通过依据。

---

# 第二轮独立复审（修复后复核，2026-12-18 晚）

## 复审范围与方法

- **角色与约束**：独立复审代理 `wiring-reviewer`，仍只读生产源码/测试/合同，不改实现；全部探针在临时根/临时端口/临时数据根下运行，未触碰真实 `data/`、未重启任何运行中服务；本次新增/更新仅 `.out/social-wiring-review/` 下的探针/日志与本报告。
- **复核对象**：作者对 B-1、B-2、H-1、H-2、H-3、M-1、M-2、M-3、M-4、M-5、M-6、L-1 的修复；重点阅读 `speaker_service.py`（Host/Origin/Content-Type/override/availability/root）、`call_voice_runtime.py`（override 门、settings 同步、ended 墓碑、token/群组）、`call_voice_session.py`（consent 扫描、撤销、在途作业清理、auto_update、end/close）、`social/ingest.py` 与 `maintenance.py`（dry_run/错误分级/游标）、`standalone_webchat.py`（DATA_ROOT 与维护调度）、`voice_settings.py`、前端校准预算、插件 `src`/`lib`。
- **独立探针**：重跑原有 `probe_core.py`（F1/F3/F11/F14，F11 旧断言已按新契约拆开验证）、`probe_revoke.py`、`probe_sidecar_csrf.py`、`probe_ingest.py`（F5/F6）、`probe_real_onnx.py`（Python311/真实 ONNX/临时端口/根）、`probe_cross_root_profiles.py`（已用当前源码刷新 `fake_repo/code/lab/voice/speaker_service.py`）；新增 `probe_rereview_edges.py`（M-1/M-2/H-3 残留）、`probe_m6_compat.py`（M-6 无 legacy 与正常 JSON 请求兼容）、`probe_dryrun_copy.py`（dry_run 临时副本内容）。日志全部在 `.out/social-wiring-review/logs2/`（首轮日志仍在 `logs/`）。
- **测试与构建核对**：`py312 -m unittest tests.test_social_wiring_core_regressions tests.test_social_voice_sidecar tests.test_social_voice_http_ui tests.test_social_ingest` → **Ran 67 tests in 9.777s — OK**；全量社交 Python `unittest discover -s tests -p 'test_social_*.py'` → **Ran 277 tests in 33.832s — OK**；Node `social-call-voice.test.mjs` → **10 pass / 0 fail**，`social-*.test.mjs` → **33 pass / 0 fail**；独立逐字节比较插件 `src` 49 文件 / `lib` 49 文件 → **diffs []**；`node --check social.js`、`src/index.js`、`src/client.js` 均 exit 0。

## 复审最终结论

**需修复（不通过最终验收；无 Blocker/High 残留，但仍有 2 个 Medium 控制/契约残留与 2 个 Low 建议修复）。**

首轮 **B-1、B-2、H-1、H-2 已关闭；H-3 的主数据/控制路径已关闭，残留 R2-L1；M-3、M-4、M-5、M-6、L-1 已关闭（M-3 引入 R2-L2 轻微残留）；M-1 的 enabled 开关关闭路径已关闭，但 auto_update/scope 中段修改仍未生效（R2-M1）；M-2 的同注册表内拒绝重开与“不重用旧 consent”已关闭，但重启/TTL 后 notice_ref 复用仍违反唯一性契约（R2-M2）。** R2-M1 可在主人明确关闭自动学习后仍写出新的声纹模板版本，属于实际可复现的主控缺口；R2-M2 在侧车重启或墓碑 TTL 后可让同一 `notice_ref` 被两次通话使用并造成跨通话撤销误伤。无原始音频落盘/向量响应泄漏；正常插件路径未见新破坏。

## 修复项逐项关闭/未关闭结论

| 项 | 状态 | 独立复核证据与说明 |
|---|---|---|
| B-1 侧车跨源/无认证/override 绕过 | **已关闭** | 真实 `ThreadingHTTPServer` 探针 `probe_sidecar_csrf.py`（日志 `logs2/probe_sidecar_csrf.txt`）：恶意 `Origin: https://evil.example` + `Content-Type: text/plain` + 无 Bearer 的 `/call/open`、`/call/utterance`、`/call/end` 全部 **403 `E_FORBIDDEN_ORIGIN`**，响应无 ACAO；临时根最终 `persons_active=0, templates=0, npy_count=0, events=[]`。代码 `speaker_service.py:676-737` 强制 loopback Host、同源 Origin（若有）、单一 `application/json`、Bearer（配置时）；`speaker_service.py:755-763` + `call_voice_runtime.py:866-893` 默认 `allow_overrides=False`，带 enabled/consent_policy 的 `/call/open` 返回 403 `E_OVERRIDE_FORBIDDEN`，仅 `LYSMOR_SPEAKER_ALLOW_OVERRIDES=1` 放行。正向兼容探针 `probe_m6_compat.py`：无 Origin、无 Bearer、`Content-Type: application/json`（及 charset）的正常 POST `/embed`、`/call/open` 均 200，`/embed ok=true` 且返回 256 维，默认关闭下 `/call/open effective_enabled=false`；插件 `src/index.js:598-600` 发送 application/json、无 Origin（或仅本机同源），与该门兼容。 |
| B-2 撤销告知同意后活动会话仍可建档 | **已关闭** | `probe_revoke.py`（`logs2/probe_revoke.txt`）：revoke 全局 session consent 后 `effective_enabled_after_revoke=false, cached_consent_revoked=true`，同通话两次合格 utterance 无 deferred、`templates=0, active_templates=0, persons_active=0`，consents 仅一条全局 revoked、无 per-person 新建。`call_voice_session.py:745-887` 扫描 custody.jsonl 的 `consent.revoked`/`person.voiceprints_deleted`，`_ensure_consent():893-900` 校验缓存记录有效，`_globally_denied` 同时按 session_id/notice_ref 匹配并校验缓存 consent。 |
| H-1 真实侧车成功响应无 ok:true | **已关闭** | `probe_real_onnx.py`（Python311/真实模型，`logs2/probe_real_onnx.txt`）：健康 `available=true, legacy_verify_available=true`；默认关闭 `/diarize` 无 token/无 embedding 键/无写入；启用后真实 `/diarize`→`voiceToken`→`/call/utterance` 两次响应均 **`ok:true, reason:"ok"`**，第一次 buffered（samples=1/2）、第二次 enrollment_queued，无 embedding 泄漏；`/call/end` 成功 `cards=1,templates=1`，最终 `template_count=1, active_template_count=1`，`.npy` 1 个、临时根无任何音频文件。`call_voice_runtime.py:763-766,780-783,797-800` 对 utterance/confirm/reject 成功结果补 `ok:true`；插件 `speakerSidecarPost` 的 `data.ok===true` 现在与真实响应一致。 |
| H-2 在途 enroll 遇拒绝仍持久化 | **已关闭（最小墓碑清理符合）** | 原 `probe_core.py` F3（`logs2/probe_core.txt`）：在 `create_person` barrier 期间已进入 enroll job，随后说拒绝短语 → `r3_reason=opted_out, accepted=false, label.opted_out=true`；释放并 flush 后 `templates_after_flush=0, active_templates=0, persons_active_after_flush=0`；`store_events_after=2`（`person.created`+`person.deleted` 墓碑）。新增 `test_social_wiring_core_regressions` 的 H-2 barrier（含 `custody.enroll` 在途、inflight update）在 67 项定向测试中全部通过；`call_voice_session.py:1315-1353` 清理 revoke person consent + delete_person + delete_person_voiceprints，`:1418-1599` 在关键写入点重复检查 `_refusal_reason`。临时根无 `.npy` 残留。 |
| H-3 数据根分裂 | **主路径已关闭；残留 R2-L1** | `probe_core.py` F1（`logs2/probe_core.txt`）：同时设 `LYSMOR_DATA_ROOT=A`、`LYSMOR_DATA_DIR=B` 时 `ui_root=A, sidecar_root=A, split=false, sidecar_enabled=true, sidecar_effective=true`；静态核对 `ledger.py:41`、`voiceprints.py:245`、`voice_settings`（继承 ledger）、`call_voice_runtime.py:134` 均按 `LYSMOR_DATA_ROOT > LYSMOR_SOCIAL_ROOT > LYSMOR_DATA_DIR > FISH_DATA_ROOT` 并剥离末尾 `state`（忽略大小写）；`standalone_webchat.py:58-76` 的 `DATA_ROOT` 同步且定向测试 67 项通过。**但** `standalone_webchat.py:580-585` 的 `_social_data_root()` 仍只认旧两个 env 且不剥离 `/state`（见 R2-L1）。 |
| M-1 通话中关闭识人开关无效 | **enabled 关闭路径已关闭；auto_update/scope 残留 R2-M1（部分关闭）** | F14 单独执行（`logs2/probe_f14.txt`）：设置 enabled=true 打开通话后改 enabled=false，`session_effective_enabled_before=true → after=false`，`diarize_token_issued_after_disable=false`、再次签发=false、无 utterance token 执行，end 后 `template_count=0, persons_active=0`。R1（`logs2/probe_rereview_edges.txt`）在 enroll job 已阻塞于 `create_person` 时关闭 enabled：下一次 registry 访问同步 `session.enabled=false, policy=None, effective_enabled=false`，释放 flush 后无 active template/person/.npy（仅 `person.created`+`person.deleted` 清理墓碑）。但同一 R2 证明 **auto_update 开关中段关闭无效并写入新模板版本**（见 R2-M1）。 |
| M-2 同 call_id 结束再开复用旧告知同意 | **部分关闭（同进程/墓碑期内关闭；重启/TTL 残留 R2-M2）** | `probe_rereview_edges.py` R3（`logs2/probe_rereview_edges.txt`）：同一 registry `/call/open` 在 end 后重开返回 HTTP **409 `E_CALL_ID_REUSED`**；全新 call_id 生成不同 notice_ref 与新 consent（`test_social_voice_sidecar.py:1164-1265` 及定向测试通过）。但新建 registry（模拟重启）后同 call_id 可再次 200 open，`notice_ref` 仍为 `call:reuse-after-restart`，产生第二个不同 consent id（nonce 使 consent 记录不复用旧事件，这是有效修复），但同一 notice_ref 仍跨两次通话重复使用（见 R2-M2）。 |
| M-3 dry_run 仍写提案/decay | **已关闭（引入轻微 R2-L2）** | `probe_ingest.py` F6（`logs2/probe_ingest.txt`）：`dry_run=True` 时 `new_events=0`、`pending_proposals_after=0`、旧 claim 仍 `active`、`state_file_written=false`；随后真实运行首次 `created=1, duplicates=0`，事件新增 `person.proposed, claim.staled`。`ingest.py:654-678` 复制 `state/social` 至临时根运行 maintenance，正常 `finally` 删除（`temp_exists_after=false`）。**但**该复制把 `voiceprints/templates/*.npy` 声纹模板也复制到系统临时目录（见 R2-L2）。 |
| M-4 候选级存储异常 ok=True 且游标前进丢候选 | **已关闭** | `probe_ingest.py` F5（`logs2/probe_ingest.txt`）：让 `propose_person` 抛 `RuntimeError` 时首次 `ok=false, errors=1, retryable_errors=1`，`sources.dialogue.advanced=false, cursor_after=0`，持久化 `cursors={dialogue:0,memory:0}`、`pending_proposals=0`；恢复后重试 `collected=1, created=1, duplicates=0, proposals_after_retry=1`，仅首次真实创建。`maintenance.py:696-716` 区分 `SocialError`（确定性拒绝，可推进）与非 `SocialError`（retryable，置 `ok=False` 且不推进来源游标）；`ingest.py:739-747,805-820` 以 `retryable_errors==0` 和 source ok 决定推进/总体 ok。 |
| M-5 侧车额外加载仓库生产声纹 | **已关闭** | 用当前源码刷新 `fake_repo/code/lab/voice/speaker_service.py` 后重跑 `probe_cross_root_profiles.py`（`logs2/probe_cross_root_profiles.txt`）：`candidate_roots=[env_root]`，`loaded_social_profiles=[p_env_only]`，`leaked_fake_production_profile=false`。`speaker_service.py:265-274` 只返回统一解析根，不再追加 `repo/data`、`repo/runtime/fish_runtime`。 |
| M-6 /embed /diarize 依赖旧 people 登记 | **已关闭** | `probe_m6_compat.py`（Python311，`logs2/probe_m6_compat.txt`）在模型存在、`NPZ_PATH/PEOPLE_JSON_PATH` 指向不存在临时文件时：`_check_available(False)={"available":true,"legacy_verify_available":false,"legacy_verify_reason":"no_owner_enrollment"}`；`_check_available(True)={"available":false,"reason":"no_owner_enrollment","model_available":true,"legacy_verify_available":false,...}`；无 Origin JSON `/embed` 200 `ok=true` 返回 256 维。`speaker_service.py:155-212` 已拆分 model/legacy，仅 `/verify` 走 require_legacy。 |
| L-1 校准前端总量与服务端上限不一致 | **已关闭** | 代码审查 `social.js:22-28,1285-1294,1434-1491,1810-1840`：常量 `CALIB_MAX_TOTAL_RAW_BYTES=11MB`、`CALIB_MAX_ESTIMATED_BODY_BYTES=15.5MB`；加入文件前按原始大小预检、读取后按实际 data URL 负载+JSON 开销再检、提交前 `buildCalibBody` 校验、hint 展示总量、超限抛可读错误；定向测试中含新增 VM 回归，67 项定向/277 全量通过。 |

## 新发现清单（按严重度）

### R2-M1（Medium，验收前应修；M-1 关联残留）通话中关闭 `auto_update` 或缩减 `scope` 后，活动会话仍按旧策略自动更新声纹模板并写出新版本

- **设计/契约条款**：设计 §7.1（默认关闭/主人控制自动学习）、§7.5（主人可关闭全屋/某人自动学习；控制权在主人）；接线契约 §1（settings 由主人设置，scope/auto_update 生效）、§4（通话识人按当前主人设置运行）。
- **位置**：`code/lab/voice/call_voice_runtime.py:420-439`（`_sync_session_settings_locked` 仅判断 `settings.enabled is not True` 时把 session 关掉，enabled=true 时完全不更新 `policy`/`auto_update`）；`runtime/fish_runtime/lifekernel/social/call_voice_session.py:628,685`（`auto_update=True` 构造默认值，registry 创建 session 未传 settings.auto_update）、`:2702-2709`（`_maybe_auto_update` 只看 `self.auto_update` 与创建时 `self.policy['scope']`）；对照 `voice_settings.py:225-240`（`auto_update=False` 会从 stored scope 删除 auto_update）。
- **真实复现**：`PYTHONIOENCODING=utf-8 py312 -X utf8 .out/social-wiring-review/probe_rereview_edges.py`（`logs2/probe_rereview_edges.txt`，R2 段，临时根；预置校准+已确认 owner 模板/person-level auto_update consent）：
  - settings 开启且 auto_update=true 时 `open_call`，session.policy.scope=`["enroll","auto_update"]` 且 session.auto_update=true。
  - 通话进行中 `write_voice_settings(td, {"auto_update": False})` 成功，settings 落盘 `{"enabled":true,"auto_update":false,"scope":["enroll"]}`；调用 `reg.status('auto-off-call')` 触发 `_sync_session_settings_locked` 后，**session.policy.scope 仍 `["enroll","auto_update"]`，session.auto_update 仍 true**。
  - 随后合格、已确认匹配片段 `ao-u1`：`utterance_label_kind="matched"`，flush 后 `deferred_update_after_flush={"accepted":true,"updated":true,"template_id":"vt_9414f5f36aed45de","previous_template_id":"vt_728843e317b04416"}`，`template_count=2`（新增版本化模板）。即主人关闭自动学习后仍在写入新的声纹模板版本。
- **严重度理由**：不是原始音频/新人物建档，但仍是在主人当前设置已明确禁止自动更新后写入新的生物特征模板版本，属于主人控制失效；Medium（与首轮 M-1 同级；若产品要求“关闭自动学习立即生效”必须修）。
- **修复建议**：`_sync_session_settings_locked` 在每次受控入口读取最新 settings 后，不仅处理 enabled=false，也同步 `session.auto_update = bool(settings.auto_update)` 与 `session.policy['scope']`（或 `session.consent_policy`/notice version/text 重新计算；若 notice_text 变更，应使旧缓存 consent 失效并拒绝新写，直到新告知/同意）；如无法安全热更新则关闭当前 session 强制新通话重新开始。补「通话中关闭 auto_update → 后续匹配片段不产生 update/template.versioned」正负控测试。

### R2-M2（Medium，验收前应修；M-2 残留）侧车重启/TTL/容量淘汰后同 `call_id` 可再次 open，`notice_ref` 仍为 `call:<call_id>` 跨通话复用

- **设计/契约条款**：接线契约 §1「`notice_ref` 每次通话唯一，禁止跨通话复用」；§0.2（通话级告知覆盖本次通话）；设计 §7.1（每次互动告知参与者）。
- **位置**：`code/lab/voice/call_voice_runtime.py:401-418`（ended 墓碑仅内存字典，TTL `ended_ttl`/容量 `max_ended` 可过期或被淘汰，进程重启即丢失）、`:457-464`（仅查内存 `_ended`）；`runtime/fish_runtime/lifekernel/social/voice_settings.py:271-282`（`notice_ref='call:'+call_id`）；`call_voice_session.py:923-940`（event_id 已加入每次实例 nonce+notice_text，故新 consent 是新事件，但 `notice_ref` 仍沿用策略里的同一字符串）；`call_voice_session.py:850-879`（`_globally_denied` 把任何同 notice_ref 的全局 revoked/negative 视为本会话拒绝）。
- **真实复现**：`probe_rereview_edges.py` R3（`logs2/probe_rereview_edges.txt`，临时根）：
  - registry1：`/call/open reuse-after-restart` 200，`first_notice_ref="call:reuse-after-restart"`，产生 consent `vc_069b032eaf9e4998`；end 后同 registry 再 open → **409 E_CALL_ID_REUSED**（这部分已修好）。
  - 新建 registry2（模拟进程重启）并把 notice_text 改为 `NOTICE TWO CHANGED`：同 call_id open → **200**，`second_notice_ref="call:reuse-after-restart"`，`same_notice_ref=true`；`_ensure_consent()` 返回不同 consent id `vc_5d34e3cc342a4af2`，custody 账本出现 **2 条全局 positive consent，notice_ref 完全相同**。
  - 同样逻辑在 `ended_ttl` 到期（测试 `test_social_voice_sidecar.py:1237-1240` 明确允许）或 1024 个 ended 墓碑容量淘汰后触发；新 registry 也等同重启/部署更新场景。由于 `_globally_denied` 按 notice_ref 匹配，两次通话的撤销状态还会互相影响（旧通话随后 revoked 会使新通话被拒；fail-closed 但违反隔离）。
- **严重度理由**：nonce 修复已阻止“直接复用旧 consent 记录”这一核心隐私伤害，但契约硬要求 notice_ref 每次通话唯一，当前依赖可复用的调用方 call_id 且仅内存围栏，重启/TTL 即失效，且会造成跨通话撤销误伤；Medium。
- **修复建议**：让 `notice_ref` 自身绑定每次 open 生成的唯一内部 session UUID/随机 nonce（如 `call:<call_id>:<opaque-session-nonce>`），而不是仅用外部 call_id；或将 ended 墓碑/notice 唯一性持久化到账本并按内部唯一 id 防重。同步调整 `call_consent_policy`/证据/恢复路径与测试，断言跨重启同 call_id 的 notice_ref 必不相等且撤销旧通话不影响新通话。

### R2-L1（Low，建议修；H-3 残留）`standalone_webchat._social_data_root()` 未统一环境变量优先级与 `state` 后缀处理

- **设计/契约条款**：接线契约 §1（统一数据根优先级、末尾 `state` 剥离）、§0.5（各组件同一根）；H-3 修复摘要声称 standalone_webchat DATA_ROOT 统一。
- **位置**：`runtime/fish_runtime/lifekernel/standalone_webchat.py:580-585`（只读 `LYSMOR_DATA_DIR` 或 `FISH_DATA_ROOT`，忽略 `LYSMOR_DATA_ROOT`/`LYSMOR_SOCIAL_ROOT`，直接 `abspath` 不剥离末尾 `state`）；消费者 `:588-592`（`_owner_ref_text` 查 owner snapshot）、`:605-616`（`_address_override` 渲染称呼/关系块）、`:628-634`（`_crisis_note_for` 传 data_root）。
- **真实复现**：`probe_rereview_edges.py` R4（`logs2/probe_rereview_edges.txt`，子进程导入真实 `standalone_webchat`）：
  - 仅设 `LYSMOR_DATA_DIR=<tmp>/A/state`：`DATA_ROOT=<tmp>/A`（正确剥离），但 `_social_data_root()=<tmp>/A/state`（未剥离，指向无效根）。
  - 同时设 `LYSMOR_DATA_ROOT=<tmp>/A`、`LYSMOR_DATA_DIR=<tmp>/B`：`DATA_ROOT=<tmp>/A`（正确优先级），`_social_data_root()=<tmp>/B`（旧根分裂）。
- **影响/严重度**：仅影响称呼 override、owner 上下文与危机提示读取的根；持久化/声纹/设置/HTTP 主路径已统一，不会写错根；按有限功能影响记 Low，但同一模块两种根解析应修。
- **修复建议**：让 `_social_data_root()` 直接复用模块已解析的 `DATA_ROOT`（或共享 `resolve_data_root` 优先级/剥离函数），删除旧 env 特判；补 `DATA_ROOT == _social_data_root()` 的两种 env 组合测试。

### R2-L2（Low，建议修；M-3 修复引入的轻微隐私/清理面）`run_social_ingest(dry_run=True)` 把 custody 声纹模板 `.npy` 及 consent 账本整目录复制到系统临时目录

- **设计/契约条款**：设计 §7.1/§3.4（声纹向量是受保护独立附件，仅存 custody 保管区；数据最小化）、接线契约 §5（dry_run 只预览，不产生持久副作用）。
- **位置**：`runtime/fish_runtime/lifekernel/social/ingest.py:654-665`（`shutil.copytree` 整个 `<root>/state/social` 到 `tempfile.mkdtemp(prefix='lys-mor-ingest-dryrun-')`）；`:676-678`（正常 `finally` `shutil.rmtree(..., ignore_errors=True)`，进程崩溃/强杀时可能遗留）。
- **真实复现**：`probe_dryrun_copy.py`（`logs2/probe_dryrun_copy.txt`，临时根预置伪 `templates/vt_probe.npy` 与 custody/settings）：monkeypatch `maintenance.run_maintenance` 观察其收到的 data_root，`temp_is_real=false`，`files_seen_during_dry_run=["state/social/voiceprints/custody.jsonl","state/social/voiceprints/settings.json","state/social/voiceprints/templates/vt_probe.npy"]`；正常结束后 `temp_exists_after=false`。
- **影响/严重度**：无持久化业务副作用且通常清理成功，但 dry-run 的临时副本把生物特征模板带出 custody 根到系统临时目录，异常退出可留残留；Low。
- **修复建议**：dry_run 只复制/隔离 maintenance 实际需要的社交账本文件（events/snapshot/claims 等），排除 `voiceprints/templates/*.npy`、custody 账本或改为只读内存 overlay/临时 SocialStore；清理失败至少显式告警/记录路径；补「dry_run 期间临时根不含 .npy/原始向量」测试。

## 正常路径与测试判别力补充结论

- **正常侧车兼容**：`probe_m6_compat.py` 已证实无 Origin、无 Bearer 的普通 JSON POST `/embed` 返回 200 且 `ok:true`、256 维；带 `application/json; charset=utf-8` 的 `/call/open` 返回 200（默认关闭 effective=false）；真实 ONNX 探针带 Bearer 的整链正常。未发现修复把正常插件/本地调用拒之门外（需带 `Content-Type: application/json`，插件 `src/index.js:598-600` 已满足）。
- **回归测试已补到关键新路径**：新增/既有 67 项定向测试覆盖 B-1 恶意 Origin/类型/override、B-2 撤销后零写入、H-2 两个 barrier（create_person/enroll）与 update、H-3/ M-5/M-6 根与可用性、M-2 墓碑 TTL/容量、M-3 dry_run、M-4 retryable 等；Node 10 项覆盖成功 shape/主人门/客户端 token；`src/lib` 49/49 同步。**但测试仍缺 R2-M1/R2-M2/R2-L1/R2-L2 对应断言**（现有 `_sync_session_settings_locked` 测试只覆盖 enabled=false；根测试只断言 `DATA_ROOT` 未断言 `_social_data_root`；M-2 测试明确允许 TTL 后重开但未断言 notice_ref 唯一；dry_run 只断言真实根事件/游标不写未检查临时副本内容），故不能据 277 项全绿断言无残留。
- **复核的已知残余**：自定义数据根下 `standalone_webchat._run_maintenance` 仍用 `DATA_ROOT/../code/tools/persona_daily.py`（`standalone_webchat.py:1746,1761`），本次未改；默认仓库 `data/` 根正常，但 H-3 允许的自定义根部署下周期维护链仍可能找不到脚本（首轮已列为既有残余风险，未计入本轮新增，继续提示）。dry_run 临时目录 / 自定义根部署应在验收说明中保留限制。

## 复审最终 verdict 与是否需返工

**最终 verdict：需修复（不通过最终验收）。** 首轮 B-1/B-2/H-1/H-2 与 M-3/M-4/M-5/M-6/L-1 已关闭，H-3 enabled/持久化根与 M-1 enabled 关闭路径已关闭；**但 R2-M1（Medium，auto_update/scope 中段关闭仍产生新模板版本）与 R2-M2（Medium，重启/TTL 后 notice_ref 跨通话重复）为可复现残留，建议验收前修复**，并处理 R2-L1、R2-L2。无 Blocker/High 残留意味着主要隐私阻断已解除，但不建议在 R2-M1 主人控制仍可被旧策略绕过的情况下宣称“全部接入完成”。

---

# 第三轮复核（R2 修复复核，2026-12-18 晚）

## 复核范围与方法

- **角色与约束**：独立复审代理 `wiring-reviewer`，仍只读生产源码/测试，不修改实现；全部探针使用临时数据根/临时端口，不触碰真实 `data/`、不重启任何服务；本轮仅写入 `.out/social-wiring-review/` 下探针/日志与本报告。
- **复核对象**：R2-M1（settings 热同步 + `_job_update` 二次检查）、R2-M2（每 `/call/open` 随机 nonce 进入 `notice_ref`/evidence + `_globally_denied` 按通知实例隔离）、R2-L1（`_social_data_root()` 直接返回 `DATA_ROOT`）、R2-L2（dry_run 只复制 `events.jsonl`/`snapshot.json`）。核对文件：`code/lab/voice/call_voice_runtime.py:425-477,503-567,687-700,754-872`；`runtime/fish_runtime/lifekernel/social/call_voice_session.py:850-955,1612-1698,2725-2746`；`runtime/fish_runtime/lifekernel/social/voice_settings.py:248-290`；`standalone_webchat.py:580-582`；`social/ingest.py:646-690`；`social/http_api.py:1903-1905`；相关测试 `tests/test_social_voice_sidecar.py:1505-1690`、`tests/test_social_wiring_core_regressions.py:270-318`。
- **独立探针**：重跑 `probe_rereview_edges.py`（R1-R4）、`probe_sidecar_csrf.py`、`probe_revoke.py`、`probe_ingest.py`、`probe_final_r2.py`（本轮新增）、`probe_real_onnx.py`（Python 3.11 + 真实 ONNX + 临时端口/根）、`probe_cross_root_profiles.py`（已复制当前 `speaker_service.py` 到 `fake_repo` 后重跑）、`probe_dryrun_copy.py`；日志在 `.out/social-wiring-review/logs3/`。
- **测试与构建**：`python -m unittest discover -s tests -p 'test_social_*.py'` → **Ran 283 tests in 35.924s — OK**；Node `social-call-voice.test.mjs` → **10 pass / 0 fail**；Node `social-*.test.mjs` → **33 pass / 0 fail**；插件全量 `node --test tests/*.test.mjs` → **1061 pass / 0 fail**；独立逐字节比较 `src`/`lib` → `{"src":49,"lib":49,"diffs":[]}`；`node --check .../standalone_static/social.js` → exit 0。

## R2 修复项逐项关闭结论

| 项 | 状态 | 独立复核证据与说明 |
|---|---|---|
| R2-M1 通话中关闭/缩减 `auto_update` 与 `scope` | **未完全关闭（残留 R3-M1，Medium）** | 原复现路径已修：`probe_rereview_edges.py` R2（`logs3/probe_rereview_edges.txt`）在写 `auto_update=false` 后调用 `reg.status('auto-off-call')`，`session.policy.scope=['enroll']`、`session.auto_update=false`、`deferred_update_after_flush={"accepted":false,"reason":"auto_update_disabled"}`、`template_count=1`。**但**新增独立探针 `probe_final_r2.py` F-R2-1（`logs3/probe_final_r2.txt`）证明：若修改 settings 后没有新的 registry 请求来触发 `_sync_session_settings_locked`，在途 update 任务仍使用旧缓存属性通过检查并写入 `template.versioned`（详见 R3-M1）。 |
| R2-M2 重启/TTL 后 `notice_ref` 跨通话复用 | **已关闭** | `probe_rereview_edges.py` R3：同 registry 重开 **409 `E_CALL_ID_REUSED`**；新 registry（模拟重启）同 `call_id` 重开得到不同 `notice_ref`（`call:reuse-after-restart:<24位hex>` 两次不同，`same_notice_ref=false`）和不同 consent id，全局 consent 两条各自唯一 notice_ref。`probe_final_r2.py` F-R2-3：`notice_refs_unique=true`；撤销旧通话 consent 后新通话 `effective_enabled=true`、`_globally_denied()=false`、后续合格 utterance `reason=ok` 正常 buffered；撤销新通话自身 consent 后 `effective_enabled=false`、后续 utterance `reason=consent_denied, deferred={}, persisted=false`。代码 `call_voice_runtime.py:519,527,542` + `voice_settings.py:274,281-282` + `call_voice_session.py:876-880`。 |
| R2-L1 `_social_data_root()` 与统一 DATA_ROOT 不一致 | **已关闭** | `probe_rereview_edges.py` R4（两个真实子进程）：仅 `LYSMOR_DATA_DIR=<tmp>/A/state` 时 `DATA_ROOT=_social_data_root()=<tmp>/A`；`LYSMOR_DATA_ROOT=A` 且 `LYSMOR_DATA_DIR=B` 冲突时两者均为 A，`mismatch=false` 两次。`standalone_webchat.py:580-582` 直接 `return DATA_ROOT`。 |
| R2-L2 dry_run 临时根复制 `.npy`/custody/settings | **已关闭** | `probe_final_r2.py` F-R2-4（真实预置 `events.jsonl`/`snapshot.json` + 伪 `.npy`/`custody.jsonl`/`settings.json`，spy `maintenance.run_maintenance`）：dry_run 期间临时根仅有 `state/social/events.jsonl`、`state/social/snapshot.json`，`contains_biometric_ext=false`、`contains_custody_or_settings=false`、`temp_is_real=false`、`temp_exists_after=false`、`real_social_tree_unchanged=true`；`probe_ingest.py` F6 仍证明真实根零写入且之后真实运行首次 `created=1, duplicates=0`。未能观察临时副本的旧 `probe_dryrun_copy.py`（无账本文件时 `files_seen_during_dry_run=[]`）由 F-R2-4 补足判别力。 |

## 新发现 / 残留问题（按严重度）

### R3-M1（Medium，验收前应修；R2-M1 关联残留）在途/已排队的 auto-update 任务不重读 settings：主人关闭 `auto_update` 后若没有新的 registry 请求，仍会写出新的声纹模板版本

- **设计/契约条款**：设计 §7/§7.5（主人可随时关闭全屋或某人的自动学习，主人控制自动学习）；接线契约 §1 + 末尾补充口径 `docs/design-social-wiring-contract-2026-12-18.md:95`（“`auto_update/scope` 变更同步到 `session.auto_update` 与 `policy.scope`，在途 update 任务在 `consider_update` 前再次检查，**不允许关闭后新增模板版本**”）。
- **位置**：`code/lab/voice/call_voice_runtime.py:425-477`（`_sync_session_settings_locked` 仅在 registry 的 open/复用/augment_diarize/utterance/confirm/reject/status 入口被调用，见 `:546,565,700,765,828,845,864`）；`runtime/fish_runtime/lifekernel/social/call_voice_session.py:1612-1625,1690-1698`（`_job_update` 只检查内存缓存 `self.auto_update` 与 `self.policy['scope']`，从不重读 `settings.json`）；`runtime/fish_runtime/lifekernel/social/http_api.py:1903-1905`（主人设置写入仅调用 `write_voice_settings` 落盘，不通知另一进程的 speaker sidecar/CallVoiceRegistry）。正常生产拓扑中社交设置 HTTP 服务与侧车 `CallVoiceRegistry`（`speaker_service.py:413` 独立进程对象）不共享内存。
- **真实复现**：`PYTHONIOENCODING=utf-8 py312 -X utf8 .out/social-wiring-review/probe_final_r2.py`（独立探针，日志 `.out/social-wiring-review/logs3/probe_final_r2.txt`；临时根，预置校准+已确认 owner 模板+person-level `auto_update` consent，用 `get_template` barrier 阻塞在途 update 任务）：
  1. settings `enabled=true, auto_update=true` 时打开 `unsynced-auto-off`，session 初始 `auto_update=true, scope=['enroll','auto_update']`；合格已确认匹配片段 `u1` 入队 update 任务并进入 `custody.get_template` barrier。
  2. 主人将 settings 写为 `enabled=true, auto_update=false`（落盘后 `read_voice_settings` 返回 `auto_update=false, scope=['enroll']`）；**不**调用任何 registry 方法（真实场景下主人只经 HTTP 设置接口写文件/sidecar 正处于上一请求的异步 flush）。
  3. 释放 barrier 后观测：`session_attrs_before_any_registry_sync={"session_auto_update":true,"scope":["enroll","auto_update"]}`，`consider_update_entered=1`，`final_update_result={"accepted":true,"updated":true,"template_id":"vt_d174bc70321a48e9","previous_template_id":"vt_9d24acd83bf04dbb"}`，`template_count=2`，custody 账本出现 `template.versioned`。
- **判别力缺口**：作者新增测试 `tests/test_social_voice_sidecar.py:1620-1668`（in-flight disable）在写 settings 后调用了 `self.registry.status('auto-race')`（`:1654`），正是这次额外 registry 调用触发了 `_sync_session_settings_locked`，掩盖了“无同步请求”路径；原 `probe_rereview_edges.py` R2 同样先调用 `reg.status('auto-off-call')`。因此 283 项全绿不能证明关闭立即对在途任务生效。
- **严重度理由**：不是新人物建档或原始音频落盘，但违反“关闭自动学习后不新增模板版本”的明确契约与主人控制；影响窗口为设置切换瞬间已有 update 入队/在途的样本，仍属可复现的生物特征写入越权。按与原 R2-M1 同类的主人控制缺口记 **Medium**。
- **修复建议**：让 `_job_update` 在入口与 `consider_update` 前直接以当前 settings（经 `voice_settings.read_voice_settings(root)` 或 registry 注入的线程安全 `settings_provider` 回调）校验 `enabled/notice_text/notice_version/auto_update/scope`，不要只依赖可能过期的 session 缓存；或在 `write_voice_settings` 后由社交 HTTP 层主动通知/失效活动会话。补正负控：复用 `get_template`/`consider_update` barrier，写 `auto_update=false` 后**不调用任何 registry 方法**直接释放，断言 `consider_update` 未被调用、无 `template.versioned`、`template_count` 不变。

## 其他回归与盲区检查

- **正常路径未回退**：`probe_sidecar_csrf.py` 仍全部 403 `E_FORBIDDEN_ORIGIN`、零写入；`probe_revoke.py` 撤销后 `effective_enabled_after_revoke=false`、零模板/零人物；`probe_real_onnx.py`（Python 3.11 + 真实 ONNX）默认关闭无 token/无写入，启用整链 `/diarize`→`voiceToken`→`/call/utterance`（`ok:true`）→`/call/end` 得 1 卡 1 模板 1 `.npy`、无音频文件、响应无 embedding；`probe_cross_root_profiles.py`（当前源码刷新 fake repo）`leaked_fake_production_profile=false`；`probe_core.py` F1 根统一通过，F3 在途拒绝后 `templates_after_flush=0/persons_active_after_flush=0`（仅预期墓碑），F11 旧断言因契约要求同 registry 拒绝重开而抛 `CallReuseError`（属预期、非回归）。`probe_m6_compat.py` 在无 librosa 的 py312 上 unavailable 属环境差异，真实 ONNX 的 py311 已覆盖 M-6。
- **R2-M2 与 R2-M1 相互作用**：F-R2-3 已确认关闭/销毁旧通话后的新通话不受旧告知撤销误伤，且本通话撤销仍立即 fail-closed；未见 nonce 引入新泄漏（`open_payload` 只回 `notice_ref/version/scope`，无向量；`open_nonce` 为随机数非秘密凭证，仅作为通知实例标识）。
- **R2-L2 残余说明**：临时根仅保留两份非生物特征社交账本文件，正常结束即删（`ingest.py:680-681`）；异常强杀仍可能残留临时 `events.jsonl/snapshot.json` 文本（不含声纹向量/原始音频），按前序设计此属低风险，不另立阻塞项。
- **既有残余继续提示**：自定义数据根下 `standalone_webchat._run_maintenance` 仍使用 `DATA_ROOT/../code/tools/persona_daily.py`（默认仓库根正常；自定义外部根可能找不到调度脚本），首轮已列为既有未计入项，本轮未改。

## 最终 verdict 与是否需返工

**最终 verdict：需修复（不通过最终验收）。** R2-M2、R2-L1、R2-L2 **已关闭**；R2-M1 在有后续 registry 同步的路径上已关闭，但仍有可复现残留 **R3-M1（Medium）**：主人把 `auto_update` 关闭落盘后，若已有在途/排队的 update 任务且没有新的 registry 请求，任务仍使用缓存属性调用 `consider_update` 并写入新的模板版本（`template.versioned`）。无 Blocker/High 新增；修复 R3-M1 并补“不经 `registry.status` 的 barrier 回归”后复审即可，其余项目无需重开。

---

# 第四轮复核（R3 修复复核，2026-12-18 最终）

## 复核范围与方法

- **角色与约束**：独立复审代理 `wiring-reviewer`（非作者），只读生产代码/测试，不修改任何生产实现或合同文档；所有探针仅使用临时数据根/临时端口，不触碰真实 `data/`、不重启运行中的服务。新增探针与日志仅写入 `.out/social-wiring-review/` 和本报告。
- **复核对象**：R3-M1 修复（`code/lab/voice/call_voice_runtime.py:503-558` 为非 override 会话注入 `_settings_backed/_settings_root/_settings_module` 与创建时 `notice_text/notice_version` 快照；`runtime/fish_runtime/lifekernel/social/call_voice_session.py:1617-1672` 新增 `_refresh_settings_authorization()` 直接重读磁盘 settings 并同步 `enabled/policy/auto_update`，`:1674-1683` 在 `_job_update` 入口检查、`:1748-1759` 在调用 `custody.consider_update` 前再次检查；`:1612-1615` `_auto_update_scope_allowed()` 要求 `auto_update` 与 `policy.scope` 同时允许）。同时复核前序修复未回退。
- **独立探针复跑**（bundled Python 3.12，日志均保存于 `.out/social-wiring-review/logs4/`）：
  - `probe_final_r2.py` → `logs4/probe_final_r2.txt`：F-R2-1/F-R2-2/F-R2-3/F-R2-4 全通过。
  - `probe_rereview_edges.py` → `logs4/probe_rereview_edges.txt`：R1/R2/R3/R4 全通过。
  - `probe_sidecar_csrf.py`、`probe_revoke.py`、`probe_ingest.py`、`probe_cross_root_profiles.py`、`probe_m6_compat.py` → 各自 `logs4/*.txt`。
  - `probe_real_onnx.py`（Python 3.11 + 真实 ONNX + 临时端口/根）→ `logs4/probe_real_onnx.txt`。
  - **本轮新增独立边界探针** `probe_r3_final.py` → `logs4/probe_r3_final.txt`：在 `get_template` barrier 内、**不调用任何 registry 方法**，只修改 settings（或注入模块的 settings）验证五类边界：`notice-text`、`notice-version`、`enabled-false`、`corrupt-settings`、`scope-cut`。五个场景均得到 `entered_get_template=true`、`consider_update_calls=0`、`template_count=1`、`template_versioned_events=0`、`final_update_result={"accepted":false,"updated":false,"reason":"auto_update_disabled"}`、`flush_done=true`；前四类 `session_enabled=false`、`policy_present=false`，`scope-cut` 保持 `enabled=true` 但 `session_auto_update=false`、`policy_scope=["enroll"]`。`R3_FINAL_BAD=[]`，退出码 0。
- **测试与构建**：18 个 `tests/test_social_*.py` 全量（`python -m unittest discover -s tests -p "test_social_*.py"`）→ **Ran 284 tests in 37.631s — OK**（`logs4/full_social_python.txt`）；Node `tests/social-*.test.mjs` → **33 pass / 0 fail**（`logs4/social_node.txt`）；插件全量 `tests/*.test.mjs` → **1061 pass / 0 fail / 0 skipped**（`logs4/full_plugin_node.txt`）；`compare_src_lib.js` → `{"src":49,"lib":49,"diffs":[]}`。

## R3-M1 及前序修复逐项关闭结论

| 项 | 结论 | 独立复核证据 |
|---|---|---|
| **R3-M1** 在途 update 不重读 settings | **已关闭** | `probe_final_r2.py` F-R2-1（`logs4/probe_final_r2.txt`）：不调用 registry 方法，仅写 `auto_update=false` 落盘后释放 barrier，`consider_update_entered=0`、`final_update_result={"accepted":false,"updated":false,"reason":"auto_update_disabled"}`、`template_count=1`、无 `template.versioned`。新增 `probe_r3_final.py` 进一步覆盖 `notice_text` 改变、`notice_version` 改变、`enabled=false`、settings 损坏（fail-closed）及 scope 缩窄五种无同步路径，均零新版本、零 `consider_update` 调用。作者回归 `tests/test_social_voice_sidecar.py:1670-1728` 已补“不调用 registry”的 barrier 用例。 |
| **R2-M1** 活动通话 auto_update/notice 热同步 | **已关闭** | F-R2-1/F-R2-2：`auto_update=false` 后不调用 registry 也阻止在途 update；`auto_update=true` 且 scope 允许可在通话中重新开启；`notice_text` 改变后关闭，改回后仍保持 disabled（sticky），`policy=null`；`notice_version` 改变/ `enabled=false`/损坏文件同样 fail-closed。`scope-cut` 通过注入模块在 `get_template` barrier 内缩窄，`session_auto_update=false`、`policy_scope=["enroll"]`、`consider_update=0`。 |
| **R2-M2** 重启/TTL 后 `notice_ref` 跨通话复用 | **已关闭** | `probe_rereview_edges.py` R3：同 registry 重用 `call_id` → HTTP 409 `E_CALL_ID_REUSED`；新 registry（模拟重启）同 `call_id` 重开 200，两次 `notice_ref` 分别为 `call:reuse-after-restart:e268867804da2ae2cebcac90` 与 `call:reuse-after-restart:a6f89da76a7c8e4326bfb1e2`（`same_notice_ref=false`），consent id 不同。F-R2-3：撤销旧通话 consent 后新通话 `effective=true`、`_globally_denied=false`、合格 utterance `reason=ok`；撤销本通话 consent 后 `effective=false`、后续 utterance `reason=consent_denied, deferred={}, persisted=false`。 |
| **R2-L1** `_social_data_root()` 与统一 DATA_ROOT 不一致 | **已关闭** | `probe_rereview_edges.py` R4 两个真实子进程：仅 `LYSMOR_DATA_DIR=<tmp>/A/state` → `DATA_ROOT=_social_data_root()=<tmp>/A`；`LYSMOR_DATA_ROOT=A` 与 `LYSMOR_DATA_DIR=B` 冲突 → 两者均为 A，`mismatch=false`。 |
| **R2-L2** dry_run 临时根复制 `.npy`/custody/settings | **已关闭** | F-R2-4：dry_run 期间临时根仅含 `state/social/events.jsonl`、`state/social/snapshot.json`，`contains_biometric_ext=false`、`contains_custody_or_settings=false`、`temp_is_real=false`、`temp_exists_after=false`、`real_social_tree_unchanged=true`。`probe_ingest.py` F6 仍证真实根事件/提案/claim 零写入，随后真实运行 `created=1, duplicates=0`。 |
| **B-1** sidecar Host/Origin/Content-Type/override | **关闭无回退** | `probe_sidecar_csrf.py`：恶意跨源 `OPEN 403 E_FORBIDDEN_ORIGIN`、`ACAO=None`，UTT/END 均 403，落地 `persons_active=0, events=[], templates=0, npy_count=0, settings_enabled=false`。 |
| **B-2 / H-2 / M-1（enabled 关闭）** 撤销/拒绝及在途 enroll 清理 | **关闭无回退** | `probe_revoke.py`：撤销后 `effective_enabled=false`、`cached_consent_revoked=true`、合格 utterance deferred 均为空、模板/活动人物 0。`probe_rereview_edges.py` R1：queued enroll 在 `create_person` barrier 时 owner 关闭 settings，`status_effective_enabled=false, session_enabled=false, policy=None`；flush 后 `templates_after_flush=0, active_templates=0, persons_active=0, npy_files=[]`（仅预期墓碑 person 记录）。 |
| **H-1 / 真实 ONNX 通话链** | **关闭无回退** | `probe_real_onnx.py`：真实 ONNX `/health available=true`；默认关闭 `/diarize` 无 token 无 embedding 且零写入；启用后 `/diarize` 无 forbidden keys/token 响应脱敏，`/call/utterance` 均 `ok=true` 且 `leaks_embedding=false`；`/call/end` 得 1 卡/1 模板/1 `.npy`，`audio_files_in_data_root=[]`。 |
| **M-3/M-4/M-5/M-6** ingest/dry_run、数据根、模型可用性 | **关闭无回退** | `probe_ingest.py` F6 dry_run 真实根零写入、二次真实运行 `created=1, duplicates=0`；F5 首次模拟 store 异常 `ok=false`、来源游标不推进，重试成功 `created=1` 不重复。`probe_cross_root_profiles.py` 当前源刷新 fake repo 后 `leaked_fake_production_profile=false`。`probe_m6_compat.py` 在缺少 librosa 的 py312 上 `E_SPEAKER_UNAVAILABLE` 属环境差异；py311 真实 ONNX 探针已覆盖模型可用与 legacy 兼容路径。 |
| **L-1 / src-lib / 前端语法** | **关闭无回退** | 全量 284 Python + 33 social Node + 1061 plugin Node 全绿；`compare_src_lib.js` 49/49 字节一致、`diffs=[]`。 |

## 新发现与残余风险

- **本轮未发现新的 blocker/high/medium/low 缺陷**，R3-M1 修复未引入新的跨进程设置读取回归：默认路径（未注入 `settings_module`）与注入模块路径（`scope-cut`）均按预期 fail-closed；notice/version/enabled/损坏文件变更均阻止 `consider_update` 并保持 sticky disable；仅缩窄 scope 时保留通话识人但关闭自动学习。
- **非阻塞观察（非新增缺陷）**：`_refresh_settings_authorization()` 在 settings 文件损坏/读取异常时以 `settings={}` 处理并关闭会话，这是 fail-closed 的预期行为；主人修复 settings 后需新建通话（已关闭的旧通话按 sticky 语义不自动恢复）。
- **沿袭既有非本轮限制**：自定义数据根下 `standalone_webchat._run_maintenance` 仍以 `DATA_ROOT/../code/tools/persona_daily.py` 查找脚本（默认仓库根正常）；此项首轮已记录为既有部署限制，本轮 R3-M1 修复未触及，不作为本轮新增缺陷或阻塞项。

## 最终 verdict 与是否需返工

**最终 verdict：通过（R3 复核通过，无需返工，可完成本轮社交接线验收）。** R3-M1 **已关闭**，R2-M1/R2-M2/R2-L1/R2-L2 与首轮 B-1/B-2/H-1/H-2 等发现均保持关闭且无回退；独立探针（含本轮新增 5 个无 registry 同步边界场景）、真实 ONNX/CSRF/撤销/cross-root ingest 探针及 284 Python + 33 social Node + 1061 全量 plugin Node 测试均通过。无未关闭的 blocker/high/medium/low 代码缺陷，唯一保留的是首轮已披露、与本轮修复无关的自定义数据根周期脚本路径部署限制。
