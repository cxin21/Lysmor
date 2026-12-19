# 社交档案与关系网 · 独立全场景验收报告（2026-12-18，评审回归 + 生命周期自动对账复验版）
> **文档状态：review（审查/验收记录，非规范）** · 主题归口与最终状态见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)

- 验收人：`acceptance-tester`（独立非作者 QA，未参与实现；未修改任何生产代码或已有测试）
- 复验时间：2026-12-18 17:32–17:46（评审回归首轮）；2026-12-18 17:53–17:56（生命周期自动对账语义复验）；2026-12-18 18:09–18:12（第三轮修复后复验，Asia/Shanghai）
- 被测设计：[design-social-profiles-and-network-2026-12-18.md](../design-social-profiles-and-network-2026-12-18.md) / [design-social-implementation-contract-2026-12-18.md](../design-social-implementation-contract-2026-12-18.md)
- 对照评审：[2026-12-18-social-design-conformance-review.md](2026-12-18-social-design-conformance-review.md)（B-1/B-2/H-1/H-2/H-3/H-4/H-5/M-1..M-5）
- 新增/更新验收测试：[tests/test_social_acceptance_e2e.py](../../tests/test_social_acceptance_e2e.py)（**22 个测试**：原 12 个场景测试按修复后的安全/语义适配 + 新增 10 个评审发现回归用例；自包含、全程 tempfile 临时根、结束后清理子进程/临时目录，真实 data/config 只读指纹保护）
- 测试文件 SHA-256：`3c87aec4d83568495dd33bc34783ff4000837e16b9de8a04a6af02335b0c9e5d`（自动对账语义适配后；仅改动本验收测试，未改生产代码/已有测试）
- 被测实现快照（17:56 复验结束）：`ledger.py` SHA-256 `499b63e1f5c8e574a3b2cd43cd9a7b48de78ab1e4db339df5c1b65431ed99fc1`；`voiceprints.py` SHA-256 `bed7de5d5114ec65ecbfc38ba5a939553494f6254cbc1a97991acec2ab517fca`；`call_voice_session.py` SHA-256 `266f0edde45f36091561c6d74a10e5c0e2524afd15fedff40bf22f771142d568`；`http_api.py` SHA-256 `3b5ff73a17649894b7d052884dc282ba768e65414e0e9db78d04f1664e4195cc`
- 环境：Windows；Python 3.12.14（`C:\Users\Administrator\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\python\python.exe`，unittest + numpy）；Node v22.23.4；Google Chrome 158.0.8127.108（`--headless=new` + CDP）；全程不联网、不装依赖。

## 总览

| 范围 | 结果 | 验收测试方法（`SocialAcceptanceScenarios`） |
|---|---|---|
| A 旧部署迁移 → 真实提示词 / owner 纠正 / initiative 关系数值 | **PASS** | `test_a_legacy_migration_to_real_prompt_and_owner_correction` |
| B 真实 HTTP 权限与人物生命周期（合并/拆分/归档/恢复/隐私删除） | **PASS** | `test_b_real_http_lifecycle_privacy_and_authority` |
| C 人物档案、self 初识/权限/提案/裁决/衰减/合并建议/审计追踪 | **PASS** | `test_c_profiles_self_meeting_authority_and_audit_timeline`、`test_c_extraction_malicious_proposals_owner_decide_and_suggest_merges`、`test_c_decay_and_run_maintenance_only_stale_old_soft_learned` |
| D Python→Node 提示词/插件跨语言渲染、注入与降级 | **PASS** | `test_d_node_social_snapshot_rendering_injection_and_degrade` |
| E 声纹全生命周期、删除清理、账本自动对账/同步幂等、HTTP 元数据、通话编排 | **PASS** | `test_e_voiceprint_consent_calibration_update_reject_and_http_metadata`、`test_e_voiceprint_delete_ledger_lifecycle_sync_and_cleanup`、`test_e_call_voice_session_disabled_optout_learning_confirm_and_reject` |
| F 种子 / configure / fishpack / fish_migrate | **PASS** | `test_f_fish_seed_and_configure_save_identity_with_reseed_protection`、`test_f_fishpack_and_fish_migrate_social_ledger_integration` |
| G 真实 Chrome 浏览器 UI | **PASS** | `test_g_real_browser_ui_renders_people_sections_without_js_errors` |
| 回归 B-1 提案接受合并/拆分/级联删除 → 声纹自动对账/同步幂等 | **PASS** | `test_regression_b1_proposal_merge_split_and_cascade_voiceprints` |
| 回归 B-2 真实 HTTP Origin/CSRF Host/静态资源边界 | **PASS** | `test_regression_b2_http_origin_csrf_host_and_static` |
| 回归 H-1 隐私删除后的全局事件与声纹墓碑最小化 | **PASS** | `test_regression_h1_privacy_delete_events_and_voiceprint_tombstone` |
| 回归 H-2 intro 与 direct/relation/姓名一致性（Python+Node+Prompt） | **PASS** | `test_regression_h2_intro_consistency_python_and_node` |
| 回归 H-3 未清洗旧人格在真实 prompt/Node/seed 的 self-only 清洗 | **PASS** | `test_regression_h3_legacy_persona_sanitized_in_prompt_node_and_seed` |
| 回归 H-4 通话确认升格时合并旧初识卡与观察/模板迁移 | **PASS** | `test_regression_h4_confirm_speaker_merges_provisional_and_moves_observations` |
| 回归 H-5/M-1 通话告知同意作用域/会话绑定/全局拒绝/跨信道隔离 | **PASS** | `test_regression_h5_m1_consent_scope_session_and_cross_channel`、`test_regression_h5_call_session_notice_denial_and_person_auto_update` |
| 回归 M-2 慢 consider_update 下 process_utterance 即时返回、flush 完成 | **PASS** | `test_regression_m2_slow_update_is_async_and_completes_on_flush` |
| 回归 M-3/M-4/M-5 合并锁投影 / 改名同步 / Node 数值脱敏 | **PASS** | `test_regression_m3_m4_m5_merge_lock_rename_and_node_numeric` |

**最终结论（final verdict）：PASS（验收通过，0 FAIL，0 阻塞缺陷）。** 评审报告中的 B-1/B-2/H-1..H-5/M-1..M-5 均已由独立回归用例在真实临时目录、真实 HTTP/Node/VoiceprintCustody 上复验通过；生命周期自动对账语义（立即生效、显式 sync 幂等、核心模板/隔离/级联删除保证不放宽）在 17:53–17:56 补验全部通过。

## 执行命令与真实输出摘要

1. 新增/更新验收测试全量（22 项）：

   ```powershell
   C:\Users\Administrator\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\python\python.exe -X utf8 -m unittest tests.test_social_acceptance_e2e -v
   ```

   输出（最终一轮，自动对账适配 + H-4 强化后）：22 个测试全部 `ok`；`Ran 22 tests in 12.640s`，`OK`。日志：[full3.txt](../../.out/social-acceptance/full3.txt)。

2. 全量社交 Python 测试 discover（含本验收文件与所有现有 `test_social*.py`，确认互不污染）：

   ```powershell
   C:\Users\Administrator\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\python\python.exe -X utf8 -m unittest discover -s tests -p "test_social*.py" -v
   ```

   输出（最终一轮，含本文件最终版）：`Ran 193 tests in 29.057s`，`OK`（含本文件 22 项与此前全部社交测试及评审回归新增测试）。日志：[discover3.txt](../../.out/social-acceptance/discover3.txt)。

3. 相关 Node 社交测试：

   ```powershell
   node --test dsh-plugin/lysmor-companion/tests/social-*.test.mjs
   ```

   输出：`# tests 23`、`# pass 23`、`# fail 0`、`# cancelled 0`、`# skipped 0`。日志：[node-social2.txt](../../.out/social-acceptance/node-social2.txt)。

4. 真实数据保护与清理：验收基类每个测试在 setUp/tearDown 对真实 `data/state/social`、`data/state/persona`、`data/state/relationship.json`、`data/lifekernel/state/life_state.json`、`config.json` 做 SHA-256 指纹比对，任何变化即失败；22 项全 PASS。复验后确认真实 `data/state/social` 仍只有 `.events.lock / events.jsonl / snapshot.json`，`voiceprints` 不存在；所有测试子进程/Chrome 已清理，`%TEMP%\lysmor-social-accept-*` 无残留。

5. 复验过程中的时序说明（如实记录）：复验开始时 `voiceprints.py` 新增了“全局告知同意必须带非空 session_id/call_id”的校验，而 `call_voice_session.py` 尚未同步传参，导致其自身旧的 20 项测试 9 failures/2 errors 与验收 E 的 1 项失败；已即时回报 lead，未放宽断言。约 17:38–17:43 两文件与 `test_social_call_voice_session.py` 修复落盘后重跑，上述失败全部消失。另 E 旧用例按 M-2 新异步语义适配：第二段声音后断言 `deferred.enroll.status == 'queued'`，`flush_pending()` 返回 `pending=0, errors=[]` 后再断言 `status == 'enrolled'`（仍断言最终落盘，未放宽为“不落盘”）。

## 本次适配说明（仅测试 fixtures/断言，非生产代码）

- **B-2**：`http_request` 对所有 `POST /api/social/*` 自动带自定义头 `X-Lysmor-Owner: 1`；GET 仍不带该头（新契约只要求写请求带）。
- **H-2**：原 A 场景 HTTP 纠正 fixture `new_intro="这是澈哥，我的朋友"` 与迁移后 confirmed 关系 `family/家人` 冲突，按新语义 intro 被隐藏为 None；改为一致的 `new_intro="这是澈哥，我的家人"` 并继续断言 prompt 含「澈哥」、不含旧 intro/阿澈/爸爸/老爸及锁值。F 场景 `intro="这是阿澈，我的主人"` 同理改为与家人一致的 `这是阿澈，我的家人`（另处改为 `这是主人，我的家人`），保留“owner 纠正后同目标重跑 seed 不回滚”的断言意义。
- **M-2 异步**：E 通话用例所有自动更新/新声纹落盘断言均等待 `flush_pending()` 并断言 `errors=[]`；H-4/M-2 新用例同时断言“即时路径不等待”和“flush 后确实完成”。
- **提示词真实装配**：验收子进程除 `standalone_prompt.build_prompt` 与 `standalone_webchat._address_override` 外，新增采集真实 `standalone_webchat._self_persona()` 并按 `_reply` 的真实顺序拼接 system prompt，供 H-3 检验旧 `identity.txt` 的读取清洗（不改变 A 场景对 prompt/address 的原有断言）。

## 补验：生命周期自动对账语义（2026-12-18 17:53–17:56）

主代理在 `ledger.py` 增加生命周期自动对账：`decide_proposal(accept=True)` / `merge_persons` / `split_merge` / `archive_person` / `restore_person` / `delete_person` 通过 `_notify_voiceprints()` 立即创建 `VoiceprintCustody` 并调用 `sync_with_ledger(store)`（幂等，失败不阻断账本写入）。因此旧测试中“显式 `sync_with_ledger` 才返回 moved/archived/restored/split 计数”的断言已过时，仅调整这些断言，**未放宽核心生命周期保证**：

- **E `test_e_voiceprint_delete_ledger_lifecycle_sync_and_cleanup`**：
  - `store.archive_person('p_arch')` 后直接新建 `VoiceprintCustody(root)`（及原实例）断言 `person_status='archived'`，`match` 立即 `unknown` 且候选不含 `p_arch`；显式 `sync_with_ledger` 断言 `processed=0`、`archived=[]`、custody ledger 行数不变。
  - `store.restore_person('p_arch')` 后立即断言新实例 `person_status='active'`、`match` 立即 confirmed `p_arch`；显式 sync 断言 `processed=0`、`restored=[]`、ledger 行数不变。
  - `store.merge_persons(['p_m'],'p_t')` 后立即断言 `p_m.status='merged'/merged_into='p_t'`、`get_template(t_m).person_id='p_t'`、`p_t.consent_count=2`、`p_m.consent_count=0`、`match(dim,3)` confirmed `p_t`；显式 sync 断言 `processed=0`、`moved_templates=[]`、ledger 行数不变。
  - `store.split_merge(ev_merge['id'])` 后立即断言 `p_m.status='active'`、`t_m.lifecycle='quarantined'`、`t_t.lifecycle='active'`、`match(dim,3)=unknown`、`match(dim,4)=p_t`；显式 sync 断言 `processed=0`、`restored_persons=[]`、`quarantined_templates=[]`、ledger 行数不变；`bind(t_m,'p_m')` 重新 confirmed `p_m` 的断言保留。
  - 删除级联（`delete_person` 自动清理）、墓碑、`.npy` 计数、无向量/无音频扫描、最终幂等与真实 data 指纹保护均保留原断言。
- **B-1 `test_regression_b1_proposal_merge_split_and_cascade_voiceprints`**：
  - 真实 HTTP `POST /api/social/proposals/{id}/decide {accept:true}` 后**不再手动 sync**，直接新建 custody 断言源模板 `person_id='p_tgt'`、`status('p_src')='merged'/merged_into='p_tgt'`、`match(v_src)` confirmed `p_tgt`；显式 sync 再断言 `processed=0`、`moved_templates=[]`、`merged=[]`、voiceprint ledger 行数不变。
  - 真实 HTTP `POST /api/social/split` 后直接新建 custody 断言 `p_src` active、源模板 `lifecycle='quarantined'`/`split_pending_owner=True`、`match` 非 confirmed 且 `person_id=None`；显式 sync 断言幂等（`processed=0`，`restored_persons=[]`、`quarantined_templates=[]`，ledger 行数不变）；`bind` 重新绑定回 `p_src` 保留。
  - 第二组接受合并后立即断言模板已归 `p_tgt2`、`p_src2` 已 merged，显式 sync 幂等；随后 HTTP 删除 `p_tgt2` 无手动 sync 仍级联删除 `p_src2` 的 `.npy`、双墓碑无 reason、match unknown 的断言保留。
- **H-4 `test_regression_h4_confirm_speaker_merges_provisional_and_moves_observations`**（加强）：`confirm_speaker` 后直接新建 custody 断言旧初识人物 `person_status='merged', template_count=0`（不再等手动 sync），显式 sync 断言 `processed=0`、`moved_templates=[]`、ledger 行数不变，再验证 `match(new_vec)` confirmed `p_lin` 与后续即时标签。

## 新增回归覆盖与关键证据

### B-1（提案接受合并/拆分/级联删除声纹）— PASS
- 真实临时根 `SocialStore + VoiceprintCustody` 合成向量：`p_src` 已同意 enrolled（.npy 存在，match 为 confirmed p_src）；`store.propose_merge(['p_src'],'p_tgt',writer='agent')` 后经真实 HTTP `POST /api/social/proposals/{id}/decide {accept:true}` 返回 200，`result.kind=proposal.decided`，取回 decision event id。
- `decide_proposal(accept=True)` 自动对账（**无需手动 sync**）：新建 `VoiceprintCustody(root)` 立即看到 `get_template(tid).person_id='p_tgt'`、`status('p_src').person_status='merged'`/`merged_into='p_tgt'`、`match(v_src)` → confirmed `p_tgt`；随后显式 `sync_with_ledger(store)` 为纯幂等 no-op（`processed=0`、`moved_templates=[]`、`merged=[]`、voiceprint ledger 行数不变）。
- 真实 HTTP `POST /api/social/split {merge_event_id: decision_event_id}` → 200，snapshot 中 `p_src/p_tgt` 均 active；`split_merge` 自动对账，新建 custody 立即看到源模板 `lifecycle='quarantined'`、`quarantined=True`、`split_pending_owner=True`；match 不再 confirmed 且 person_id=None；显式 sync `processed=0, restored_persons=[], quarantined_templates=[]` 且 ledger 行数不变；owner `bind(tid,'p_src')` 后重新 confirmed `p_src`。
- 第二组：接受提案合并后自动对账，模板立即迁到 `p_tgt2`、`p_src2` 立即 merged（显式 sync `processed=0`、`moved_templates=[]` 且 ledger 行数不变）；经真实 HTTP 删除 `p_tgt2`（reason 含隐私姓名）后**新实例且不手动调用 sync**：`p_tgt2` 与级联 `p_src2` 均 `tombstoned=True, person_status='deleted', template_count=0, consents=[]`，源模板 `.npy` 已删除，match = unknown/person_id=None；墓碑无 `reason`、不含删除理由；再次 `sync_with_ledger` → `processed=0, reconciled=[]` 且 custody ledger 行数不变。

### B-2（真实 HTTP 同源/CSRF/Host/静态资源）— PASS
- 真实子进程 `standalone_webchat.Handler/ThreadingHTTPServer` + urllib 自定义 headers：
  - 恶意 `Origin: https://evil.example`：`OPTIONS /api/social/address` → 403 `forbidden_origin`，无 `Access-Control-Allow-Origin/Methods/Headers`；`GET /api/social/snapshot` → 403、无 `owner_id`、无 ACAO；`POST /api/social/address`（即使带 owner header）→ 403，快照不含被篡改称呼。
  - `POST` 无/错 `X-Lysmor-Owner`（缺省、`0`、`yes`）→ 403 `owner_header_required` 且无 ACAO，快照逐字段不变。
  - 同源 `Origin: http://127.0.0.1:port` + `X-Lysmor-Owner: 1` → 200 ok=true，resolved 更新为同源新称呼，响应无 ACAO；带/不带同源 Origin 的 GET 均 200 且无 ACAO。
  - `Host: evil.example` 或 `Host: 127.0.0.1.evil.example:port` → 403 `forbidden_host`，无 `owner_id`、无 ACAO、快照不含“坏 Host”；`Host/Origin=localhost:port` 同源组合 200 且无 ACAO。
  - `/social`、`/social.js`、`/social.css` 遇恶意 Origin 或非 loopback Host 均 403 且无 ACAO；正常 GET 200（/social 含「小满的人物志」）且无 ACAO。

### H-1（隐私删除后的全局事件/墓碑自由文本）— PASS
- 目标人物 `p_target`：owner 通过真实 HTTP 接受其 formal_name 提案，`corrected_value='隐私秘密姓名乙'`、`note='包含秘密备注ABC'`；随后写入 learned impression「秘密印象内容XYZ」并由 self retract（reason「涉及隐私秘密姓名乙」）；同时以 subject_label「秘密生物标签XYZ」同意并 enroll 声纹（.npy 存在）；HTTP 删除该人物（reason「隐私删除理由秘密」）。
- 结果：.npy 消失；详情 `person` 键严格为 `{id,status,deleted_at,merged_into}`；`GET /api/social/events?limit=500` 仍含无关人物事件（≥1 条），但 detail、全局 events、`events?person_id=p_target`（events=[]）、`proposals?status=all`、`snapshot`、`voiceprints/p_target`、`voiceprints` 全部不含上述姓名/备注/初始名/印象/撤回理由/删除理由/生物标签/猜测名字。
- 声纹原始 `custody.status('p_target')`：`tombstoned=True`，tombstone 键仅限 `person_id/kind/tombstone/biometric/deleted_at/by/templates_deleted/consents_deleted`，无 `reason`/`note`，custody ledger 原文不含删除理由；HTTP 声纹响应同样为脱敏墓碑且不含理由。

### H-2（intro 与 direct/relation/正式名一致性，Python+Node+Prompt）— PASS
- owner 仅改 direct=小澈（无 intro）：`resolved.intro=None, intro_certainty='none'`（不回退旧 preset intro），`relation=家人`；真实 prompt 含「小澈」，不含旧 intro「这是阿澈，我的家人」；真实 HTTP 仅改 direct=澈哥 同样 `resolved.intro=None`。
- 关系由 family 改为 friend（旧 preset intro 仍在账本）：`resolved.relation='朋友'/relation_kind='friend'`，`intro=None`；真实 prompt 不含旧家庭 intro。
- 合法保留：`formal_name=小明` confirmed + direct=明明 + relation=friend + intro「这是小明，我的朋友」→ resolved 保留 `direct=明明, intro=这是小明，我的朋友, intro_certainty=confirmed`；`resolve_address` 一致。
- 真实 Node（src/social.js）：三份 Python snapshot 下 `resolveOwner/renderRelevantPeople` 与 Python 同规则：direct-only 与 relation-changed 均无“介绍：”，合法 intro 输出「介绍：这是小明，我的朋友（确定）」「称呼：明明（确定）」「关系：朋友（确定）」；另对 Node 输入手工篡改的 snapshot（把合法 intro 改为冲突的「我的家人」）验证 Node 自身的 `introConsistentWithResolved` 也会隐藏它（即使 resolved 中残留脏 intro）。

### H-3（旧人格在真实 prompt / Node / seed 的 self-only 清洗）— PASS
- 未迁移旧根（无 social 账本）：`identity.txt` 含「阿澈是她的家人，也是她的主人。平时她会叫阿澈爸爸，或者老爸。她要尊重用户的边界，不编造阿澈的隐私。小满…喜欢画画和写日记」；`identity_anchor.txt` 含旧「是阿澈的家人；她叫用户「阿澈」」。子进程真实运行 `build_prompt + _address_override + _self_persona` 并按 `_reply` 顺序拼 system：prompt/address/system/persona 均不含「爸爸」「老爸」「阿澈」「主人」「叫用户」「是她的家人」；system 保留「小满」「喜欢画画」「边界」；磁盘 anchor 保持原始未改（只读消费）。
- Node `persona.readPersonaCard({repoRoot: oldDir}) + renderPersonaCard + section.buildSectionParts`：`initialized=true`、`pack.anchor=''`，文本保留「小满」「喜欢画画」「边界」，不含「阿澈」「爸爸」「老爸」「主人」「叫用户」「家人」。
- seed 路径：`fish_seed.validate_seed` 对含上述旧文本的合法 seed 返回 ok；`write_seed(confirm=True)` 后 `identity.txt` 为「小满是一个虚拟女孩，喜欢画画和写日记。她要尊重在意的人的边界，不编造别人的隐私。」（无旧关系/称呼），`identity_anchor.txt` 为「小满，住在电脑里那间小屋的女孩。」；seed 根真实 run 的 prompt/address/system/persona 不含爸爸/老爸，persona 不含旧「阿澈」关系断言（seed 账本里合法确认的 owner 阿澈仍正常出现在社交称呼段），persona 保留小满/喜欢画画/边界；Node 对 seed 根同样通过。
- seed 结果与 Node 卡内容与 H-3 评审探针的残留「或者老爸」场景对应，未再出现残留。

### H-4（通话确认升格合并旧初识卡）— PASS
- 真实 `SocialStore + VoiceprintCustody + CallVoiceSession`（合成向量+合成校准，`session_id='h4-session'`）：新声音第 1 段（带 observation「今天声音有点沙哑」）→ unknown、deferred.learning=buffered、无新人物；第 2 段 → deferred.enroll=queued，`flush_pending()` 后 enrolled，初识卡 `p_new` 为 provisional/active，`current.recent.value='今天声音有点沙哑'`，persons_active 由 2→3。
- owner `confirm_speaker('B','p_lin',by='owner')`：返回 `ok=True, merged_old_person=True, old_person_id=p_new, old_person_status='merged', merge_event_id=...`，模板绑定到 `p_lin`，label 立即 matched「秀兰阿姨」。
- 快照：`p_new.status='merged', merged_into='p_lin'`；`p_lin` active；active 人物数回到 2，不再存在 active+provisional 的重复人物；旧卡 learned observation 投影为 `p_lin.current.recent.value='今天声音有点沙哑'`。
- 声纹：模板 person_id=p_lin、status=confirmed、bind=owner_confirm、lifecycle=active；`confirm_speaker` 内 `merge_persons` 自动对账，**新建 custody 直接断言**（无需手动 sync）`status(p_new)` 为 `person_status='merged', template_count=0`；随后显式 `sync_with_ledger(store)` 幂等（`processed=0`、`moved_templates=[]`、ledger 行数不变）；`match(new_vec)` confirmed `p_lin`；下一段 utterance 标签 matched「秀兰阿姨」/p_lin，resolve 一致；`session.close()` 清理 worker。

### H-5 / M-1（同意作用域、会话绑定、全局拒绝、跨信道隔离）— PASS
- 声纹级：全局 `no_objection` 告知同意（notice_ref/call-1, session_id/sess-1）person_id=None；无显式同人同意时 `enroll('p_other', writer='owner', status='confirmed')` 抛 ConsentError；复用旧同意到 `session_id='sess-2'` 抛 ConsentError；用旧全局同意做 owner confirmed 登记（即使同 session）抛 ConsentError；同 session `self_initial` acquaintance 登记是唯一允许路径，且 `status('p_new').auto_learn_allowed=False`。
- 仅有 person-level `enroll` 同意、无 auto_update：`auto_learn_allowed=False`；`consider_update` 返回 accepted=False/updated=False、reason `no_auto_update_consent`，模板 version 仍 1；补记 person-level auto_update 同意后 `auto_learn_allowed=True`，`consider_update` accepted/updated、新模板 version 2。
- 全局拒绝：先记录全局 no_objection 再记录同 notice_ref/session 的全局 denied 后，用旧同意 id 在同 session 做 self_initial 登记抛 ConsentError，`status().template_count=0`，无显式同意登记亦抛。
- M-1 跨信道：enroll `p_phone` channel=phone（confirmed、质量 .9）；`match(vec, channel='headset')` 不 confirmed 且 person_id=None；`match(channel='phone')` 与 `match()`（无 channel）均 confirmed p_phone。
- 通话级（真实 CallVoiceSession）：旧 session 的全局 notice 同意（old-session/old-notice）不会被新 session 复用——新 session 登记的新人物其模板 consent 与 person-level consents 均绑定 `session_id='new-session'`、id ≠ 旧同意、scope 不含 auto_update，`status.auto_learn_allowed=False`。
- 通话级无 person-level auto_update 同意：匹配即时返回 matched p_owner，deferred.update=queued；flush 后 accepted=False/updated=False、reason=`no_auto_update_consent`，模板 version 仍 1、template_count=1（全局 policy 含 auto_update 也不能绕过）。
- 通话级全局拒绝：先全局同意再全局 denied（notice_ref/session 匹配）后创建 session，两段带 observation 的 utterance 均 accepted=False/reason=`consent_denied`、label unknown/中性文本；store events 与 custody ledger 行数完全不变，template_count=0，flush pending=0。

### M-2（慢 consider_update 不阻塞即时标签）— PASS
- 真实 `CallVoiceSession` + 合成校准 + owner 已确认模板（person-level enroll+auto_update 同意）；把 `custody.consider_update` 包一层 `time.sleep(0.35)` 并记录调用次数。
- 调 `process_utterance`（匹配 owner）：瞬时返回 accepted=True、label matched p_owner，耗时断言 `< 0.15s` 通过；此时 `deferred.update={status:'queued', accepted:None, updated:False}` 且慢函数调用次数为 0。
- `flush_pending()` → pending=0、errors=[]、慢函数恰好调用 1 次、deferred.update accepted/updated=True、template_id 指向 version 2 新模板（旧模板 lifecycle=superseded）；随后恢复原方法并 `session.close()`。

### M-3 / M-4 / M-5 — PASS
- **M-3**：`p_s` 上 owner confirmed formal_name「源纠正名」形成锁后 `merge_persons(['p_s'],'p_t',writer='owner')`：`p_t.current.formal_name.value='源纠正名'`（writer=owner）；随后 `record_claim('person','p_t','formal_name','预设旧名',layer='confirmed',writer='preset')` 抛 `AuthorityError`，值仍为源纠正名且 writer=owner。接受 merge 提案路径（`decide_proposal(accept=True)`）同样：preset 写 target 被 AuthorityError 拒绝，保留「源二纠正名」。
- **M-4**：HTTP `POST /api/social/people/p_x/update {display_name:'新名'}`（原正式名/称呼/intro 均为「旧名」/「这是旧名，我的邻居」）：`display_name='新名'`，`current.formal_name.value='新名'`（writer=owner，locked），locks `person:p_x:formal_name.value='新名'/by=owner`；`resolved['self>p_x'].direct='新名'`、`intro='这是新名，我的邻居'`、`relation='邻居'`；resolved 与真实 prompt 均不含「旧名」；磁盘 snapshot 的 resolved 投影同样无「旧名」（append-only 历史 claim/address 仍按设计保留在 claims/addresses 账本投影）。
- **M-5**：真实 Python snapshot 中 `p_lin.current` 含 impression「笑起来很和气」、closeness=0.87、clue=0.77（learned）；Node `renderRelevantPeople(snapshot,{text:'林秀兰'})` 保留「林秀兰」「笑起来很和气（她的认识）」「很亲近」，且不含 `0.87/0.77/0.123456/0.234567/relationship_metrics/关系数值/亲疏：0.87`（数字 closeness 映射为定性「很亲近」，任何数字型 soft claim 不序列化原值，relationship_metrics 整项跳过）。

### A–G 原有场景复验（保持原覆盖，全部通过）
- A/F 仅按新 H-2 语义把互相矛盾的 fixture intro 改为与 confirmed family 关系一致（见“本次适配说明”），其余断言保持；A 的迁移/snapshot 5 事件/self-only persona/真实 prompt 阿澈且无爸爸老爸/HTTP 纠正 direct=澈哥+新 intro/锁/initiative_engine 随 metrics 变化等全部通过。F 的 seed self-only、5 条 preset 事件、owner/relationship_metrics/address/relation、再次 seed 不回滚、configure.save_identity 已有账本不被覆盖、fishpack 含 social 排除 voiceprints、fish_migrate 迁移/已有账本保留全部通过。
- B 的 96 次真实 HTTP 提权矩阵、owner 纠正后 preset 拒绝、手改 snapshot 自愈、合并/拆分/归档恢复/隐私删除均通过；C 的 self 初识/13 类越权/软字段/保守抽取幂等/恶意 extractor 降级/owner corrected_value 接受与拒绝/合并建议/衰减/审计通过；D 的 Node 只读渲染/按需注入/防泄漏/provisional 未定/损坏缺失旧 schema 降级/persona self-only 通过；E 的声纹基本生命周期、校准、阈值、更新/回滚/拒绝隔离、HTTP 元数据脱敏、删除清理、sync 幂等、通话默认关闭/opt-out/确认/reject 通过（通话落盘断言已适配 M-2 异步）；G 的真实 Chrome 158 headless 渲染/点选/各区块/strict JS 错误检查通过，截图与 DOM 证据保留在 [.out/social-acceptance/ui-social.png](../../.out/social-acceptance/ui-social.png)、[ui-dom.html](../../.out/social-acceptance/ui-dom.html)。

## 缺陷

- **阻塞 / 一般 / 轻微产品缺陷：0 条（本轮复验未发现未修复的违约项）。** 评审报告的 B-1、B-2、H-1..H-5、M-1..M-5 均已被实现修复并由本报告回归用例通过。
- **观察项（非阻塞，仅记录）**：
  1. Chrome 加载 `/social` 时仍有一条无害 `favicon.ico` 404 日志（页面 head 未声明 favicon；[`social.html`](../../runtime/fish_runtime/lifekernel/standalone_static/social.html)）；验收仅将 `/favicon.ico` 404 排除在 JS 错误断言外，其余 log/console/exception 仍严格断言为空。
  2. （已在前一轮修复验证）H-4 `confirm_speaker` 合并旧初识卡后 `VoiceprintCustody.status(old_pid).person_status` 曾需手动 sync 才变 `merged`；主代理加入 `merge_persons` 等账本生命周期自动对账后，本回归已加强为确认后直接断言新 custody 实例为 `merged`，手动 sync 仅验证幂等，原观察项关闭。
  3. （已在前一轮修复验证）B-1 提案接受合并（HTTP decide）后声纹模板迁移曾依赖手动 `sync_with_ledger`；加入 `decide_proposal(accept=True)` 自动对账后，本回归已改为 decide 后立即断言模板归 target、源人物 merged、match target，手动 sync 仅验证幂等，原观察项关闭。

## 测试盲区 / 未覆盖部分 / 已知限制（如实保留）

1. **真实音频/模型未接线**：声纹与通话全部使用合成 L2 归一化向量与合成校准样本（显式阈值 + provenance 标记）；真实麦克风/WebRTC 音频采集、VAD、ASR、真实说话人分离/聚类、真实声纹 embedding 模型推理及真实通话管线尚未接线，未在本轮验收中验证音频质量/线上阈值。已验证临时目录无音频后缀文件、账本/快照无向量。
2. **真人声纹阈值校准未完成**：仓库无生产校准数据；真实授权数据未校准前 `match` 输出 `uncalibrated`、自动学习 fail-closed（安全默认符合设计，但真实环境自动学习尚不可用，需等授权样本校准）。
3. **人物志声纹 HTTP/UI 操作入口仍缺**：HTTP/UI 仍只有同意/撤销/解绑/回滚/删除/同步等入口；`enroll`、`match/试认`、`bind/改绑`、`reject`、`calibrate`、`consider_update` 没有人物志 HTTP/UI 表单（本验收通过 Python 库/真实 HTTP 通用层/通话编排库覆盖对应契约）。
4. **自主维护抽取未接入真实对话/记忆源**：`extract_proposals/record_self_meeting/update_impression` 仍为库能力；nightly_brain 仅调用无 items 的 `run_maintenance()`（suggest_merges + decay），未从 livingmemory.db/对话自动抽取。
5. **未调用真实 LLM**：提示词验收为真实 Python/Node 装配函数与模板注入结果，不评价模型真实回复风格/召回。
6. **真实浏览器覆盖范围**：仅本机 Chrome 158 headless（`--headless=new` + CDP，1440×1200），未覆盖 Firefox/Safari/移动端/响应式/无障碍；浏览器真实点击覆盖人物卡切换与渲染，增删改/合并/拆分/隐私删除/声纹按钮表单提交未逐一点击（写路径由真实 HTTP + Python 覆盖）；截图为首屏，下方区块以 DOM 文本/outerHTML 断言。
7. **真实 data/ 仅只读保护**：所有写入/迁移/打包/修复只在临时根与合成 legacy 数据上执行；真实 data 只做 SHA-256 保护与状态抽检（无 voiceprints）。
8. **并发/性能/断电原子性**：仅沿用现有测试级并发覆盖，未做多进程压力/文件锁竞争/大账本性能/断电原子性验收；Node 直接导入 `src/social.js`/`src/section.js`/`src/persona.js`，未独立复验打包 `lib/` 与真实 DSH 插件运行时装配（现有 `social-*.test.mjs` 23 项全绿提供补充）。
9. **迁移不带声纹**：`fish_migrate` 有意不迁移声纹保管区，`fishpack` 有意排除 voiceprints；迁移后需重新授权/登记，已在验收中确认目标无 voiceprints。
10. **Node 不校验快照 digest**：Node `readSocialSnapshot` 只做读取/基本 schema 校验；本地手改快照会在 Python 下次读取自愈前被 Node 消费（残余风险，属契约只读降级范围）。
11. **其他既有过渡态**：旧 `state/relationship.json` 兼容投影仍在（`load_relationship` 无快照时回退旧文件；`fish_seed` 写兼容 metrics 投影）；`dormant_candidates` 仍只建议不改变状态；同意无时间过期字段（仅显式撤销/全局拒绝）。

## 最终结论

**PASS / 验收通过。** 场景 A–G 与评审发现回归 B-1、B-2、H-1..H-5、M-1..M-5 全部 PASS；生命周期自动对账（`decide_proposal(accept)`/`merge_persons`/`split_merge`/`archive_person`/`restore_person`/`delete_person`）语义已由 E、B-1、H-4 回归用例按“立即生效 + 显式 sync 幂等”复验通过。本验收文件 22/22 通过（`Ran 22 tests in 12.640s`），全量社交 Python discover 193/193 通过（`Ran 193 tests in 29.057s`），Node 社交测试 23/23 通过，0 FAIL，0 阻塞缺陷；真实 data/ 与 config.json 未被测试触碰，临时目录与子进程均已清理。仅保留无害 favicon 404 非阻塞观察项与上述测试盲区/已知限制。

## 第三轮复审后复验（2026-12-18 18:09–18:12）

第三轮修复（H-6/H-7/H-8/M-6/M-7/M-8/L-1/L-2）落盘后，按授权仅复跑测试并更新本报告；**未修改生产代码、其他测试或本验收测试**（`tests/test_social_acceptance_e2e.py` 保持上一轮 SHA-256 `3c87aec4d83568495dd33bc34783ff4000837e16b9de8a04a6af02335b0c9e5d`，原有 22 项断言无需按新语义改动，仍全部通过）。

### 第三轮独立实跑命令与结果

1. 验收测试全量：`python -X utf8 -m unittest tests.test_social_acceptance_e2e -v` → `Ran 22 tests in 12.407s`，`OK`（22/22）；日志 [round3-e2e.log](../../.out/social-acceptance/round3-e2e.log)。
2. 全量社交 Python discover：`python -X utf8 -m unittest discover -s tests -p "test_social*.py" -v` → `Ran 210 tests in 35.871s`，`OK`（210/210，含本验收文件 22 项与第三轮新增回归用例）；日志 [round3-discover.log](../../.out/social-acceptance/round3-discover.log)。与主代理当前全量口径（210 Python tests OK）一致。
3. Node 社交测试：`node --test dsh-plugin/lysmor-companion/tests/social-*.test.mjs` → `# tests 23 / # pass 23 / # fail 0`；日志 [round3-node-social.log](../../.out/social-acceptance/round3-node-social.log)。主代理并行全量相关 Node 实跑为 156 pass。
4. 范围外补充观察（不计入社交验收结论）：本机另跑插件全部 `tests/*.test.mjs` 得 1050/1051，唯一失败为非社交的 `workbench.test.mjs:34` 仓库根路径环境断言（期望旧目录 `d:\\lysmor`，当前检出 `D:\\DSH-PLUGIN\\Lysmor`，实际得到其父级路径）；与第三轮社交改动无关，未作修改。日志 [round3-node-all.log](../../.out/social-acceptance/round3-node-all.log)。
5. 真实数据保护/清理：验收基类内置真实受保护路径 SHA-256 指纹比对 22 项全通过；复验后 `data/state/social` 仍仅 `.events.lock / events.jsonl / snapshot.json`（无 voiceprints），`%TEMP%\lysmor-social-accept-*` 无残留，所有测试 HTTP 子进程/Chrome/CDP 进程由用例清理。

### 第三轮修复回归证据（均包含在上述 210/210 Python 通过中）

- **H-6 正式名 intro**：`test_formal_name_intro_reaches_build_prompt_address_and_system`、`test_formal_name_intro_is_kept_when_direct_differs`、`test_formal_name_intro_is_kept_by_webchat_and_video` 等通过：正式名「小明」与称呼「明明」不同，合法 intro「这是小明，我的朋友」经 resolver 单源保留进真实 build_prompt/address/system。
- **H-7 `/api/prompt-fragment` 同源守卫**：`test_prompt_fragment_is_protected_like_social_api` 通过：恶意 Origin/Host、OPTIONS、缺 owner 头/同源规则与 `/api/social/*` 一致，无 wildcard CORS；正常同源仍可用。
- **H-8 多别名 seed 解析**：`test_legacy_cleanup_removes_multi_clause_alias_residue`、`test_parse_rejects_long_multi_alias_chains_and_keeps_defaults`、`test_sanitize_old_multi_clause_persona_drops_alias_residue`、`test_sanitize_removes_alias_definition_and_trailing_alias_fragments`、`test_write_seed_and_ledger_never_confirm_multi_alias_text` 通过：旧多别名句清洗干净，不再确认多别名文本。
- **M-6 intro-only 保留 direct**：`test_m6_intro_only_and_clear_intro_keep_confirmed_direct` 与 `test_m6_partial_address_update_keeps_direct_and_locks`、`test_address_explicit_intro_clear_and_clear_intro_flag` 通过：只提供 intro 不清空 confirmed direct，显式 clear_intro 才清。
- **M-7 合并关系锁**：`test_merged_source_owner_lock_protects_target_direct_and_proposal_merge` 通过：源人物 owner 锁阻止 preset 写 target 的确定字段。
- **M-8 全局拒绝撤销 notice 派生 per-person 同意**：`voiceprints.py` 测试 `# 17b` 场景通过：全局 denied 撤销由旧全局告知同意派生的个人同意，后续 enroll/自我登记拒绝且不落盘。
- **L-1 confirm 幂等**：`test_h4_confirm_merges_provisional_card_migrates_observation_and_is_idempotent` 与通话测试 `# L-1` 断言通过：重复 `confirm_speaker` 不产生重复合并/副作用，结果稳定。
- **L-2 信道不匹配**：`test_consider_update_person_id_reports_channel_mismatch_and_keeps_template`、`test_channel_mismatch_and_missing_auto_update_scope_skip_updates` 通过：跨信道更新被明确拒绝且旧模板不变。

第三轮被测实现快照 SHA-256（18:12）：`ledger.py` `0c907d3c2f2e095524be6793ea4df00de32a0514d64fcf29e5b94b7f18894ac7`；`voiceprints.py` `66342c7ba71897ba1aab8ad59b8798597c4f48763440e782100776c882a0ef15`；`call_voice_session.py` `37bb4560643bf2c5bba11a4156a5973bdf150259456443e451a3f3c6a9831208`；`http_api.py` `3b5ff73a17649894b7d052884dc282ba768e65414e0e9db78d04f1664e4195cc`；`standalone_webchat.py` `7e1ba762355902fb232f39fb69469f91bf597a00ca2750ad259d0f26f0c71560`；`fish_seed.py` `61be84e89de8d59a040b531224dade8395f67dd15d0c10e4e7f9f23c06d86223`。

### 第三轮结论

**PASS（0 FAIL，0 阻塞缺陷）。** 第三轮 H-6/H-7/H-8/M-6/M-7/M-8/L-1/L-2 修复无回归：本验收文件 22/22，全量社交 Python 210/210，Node 社交 23/23；上节所载测试盲区/已知限制（真实音频/VAD/ASR/embedding/真实通话管线未接线、真实授权样本未校准→自动学习 fail-closed、人物志声纹 enroll/试认等入口仍缺、真实 LLM 与多浏览器未测等）原样保留，未因本轮通过而放宽。
