# 社交档案与关系网设计符合性独立评审（2026-12-18）
> **文档状态：review（审查/验收记录，非规范）** · 主题归口与最终状态见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)

- 评审角色：`design-reviewer`（非作者；未参与实现）
- 评审对象：工作树中的社交档案/关系网实现（含评审过程中落盘的 `call_voice_session.py` 与新增 `tests/test_social_*.py`、`dsh-plugin/lysmor-companion/tests/social-*.test.mjs`）
- 对照文档：`docs/design-social-profiles-and-network-2026-12-18.md`、`docs/design-social-implementation-contract-2026-12-18.md`
- 约束执行：未修改任何生产代码或测试文件，未执行 git checkout/reset/clean/commit，未安装依赖、未联网；所有探针均在系统临时目录或 `.out/social-review/` 下运行，真实 `data/` 仅按只读方式检查。

## 结论

**通过（附已知限制/残余风险）。**

> **最终结论（第三轮复审，2026-12-18）**：实现代理对上一轮 H-6/H-7/H-8（High）、M-6/M-7/M-8（Medium）、L-1/L-2（Low）的修复均已由 `design-reviewer` 独立复跑确认；第一轮 B-1/B-2、H-1/H-2/H-3/H-4/H-5、M-1…M-5 的修复也保持有效。最终实跑：全量 `test_social_*.py` **210 tests OK**，Node 相关定向测试 **108 + 160 = 268 tests pass / 0 fail**，`src`/`lib` 49 文件零差异；独立真实临时目录探针覆盖 H-6/H-7/H-8/M-6/M-7/M-8/L-1/L-2 及真实 HTTP、Node 读取、声纹生命周期、隔离与删除。**本轮未发现新的 blocker/high/medium，仅记录 1 项非阻断 Low（L-3：关系同义词 intro 保守误抑制）**。详细命令、输出摘要与逐条证据见文末“复审（第三轮/最终，2026-12-18）”。

> **历史记录说明**：下方“第二轮复审”与“第一轮历史结论与发现”保留当时的证据与“不通过”结论，仅代表对应时点的旧版本；最终状态以本节及文末第三轮复审为准。第二轮当时确认了第一轮修复主体，但发现 H-6/H-7/H-8、M-6/M-7/M-8、L-1/L-2；这些均已在第三轮逐条复测关闭。已知限制（真实音频管线/校准/UI 入口/原始审计账本等）不等于核心条款未满足，已在第三轮第五节单列。

以下早期发现按严重度排列，保留为历史；每条均给出真实临时目录探针与最小修复建议。

---

## 发现清单

### B-1（Blocker，阻塞验收） 提案接受的合并/拆分不同步声纹；合并源、级联隐私删除后的声纹仍可匹配且向量保留

- **设计条款**：§3.4、§7.3、§7.5、§9（“解绑、合并、拆分、归档、删除人物时同步处置模板与检索索引；隐私删除要删向量……旧绑定不能复活”）；契约 §5 `sync_with_ledger`。
- **位置**：`runtime/fish_runtime/lifekernel/social/snapshot.py:574-593`（`proposal.decided` 接受 merge 时只在投影里合成 `mrg_*` 合并，不产生 `person.merged` 事件）；`runtime/fish_runtime/lifekernel/social/ledger.py:479-496`（只有 `merge_persons()` 产生 `person.merged`）；`runtime/fish_runtime/lifekernel/social/voiceprints.py:2329-2497`（`sync_with_ledger` 只处理 `person.deleted/archived/restored/merged/split`，其余事件落到 `2498-2505` 的 `ignored`）；`voiceprints.py:2339-2361`（删除仅按 `person_id == target` 取模板，不按快照的级联墓碑清理）；`ledger.py:508-531`（`_notify_voiceprints` 吞掉所有同步异常）。
- **问题**：`suggest_merges` 为主流维护路径，产生 `merge.proposed`，owner 在人物志点“接受”走 `decide_proposal`，不是 `merge_persons`。这条正常路径下达成的合并对声纹保管区完全不可见：源人物的模板继续 `active`、`bind_status=confirmed`，仍能 `confirmed` 匹配到已合并的源人物；拆分也不会隔离任何模板。更严重的是，合并目标之后被 owner 隐私删除时，快照会按合并关系把源人物也标为 `deleted`（`snapshot.py:438-459, 732-737`），但声纹同步只删除 `person_id == target` 的模板，源人物的 `.npy` 与同意仍留在磁盘，继续可匹配并报告 `confirmed`。
- **真实复现**：`$py .out/social-review/probe4.py`、`probe5.py`（`$py` = 任务给定 Python）。
  - `propose_merge(['p_src'],'p_tgt')` → HTTP 接受（200，decision 事件 `evt_432e1cf13fb1`）→ `sync_with_ledger(st)` 对 `proposal.decided` 返回 `outcome=ignored`；`custody.status('p_src')` 仍 `template_count=1, active_template_count=1, auto_learn_allowed=True`；`match(v_src, thresholds={0.9,0.2})` 输出 `confirmed p_src`。
  - 对 `p_tgt` 调用 `store.delete_person('p_tgt', writer='owner')`（经 HTTP 同样）后：快照 `p_src`、`p_tgt` 均为 `deleted`；`state/social/voiceprints/templates/` 仍存在 `vt_...npy`；`custody.match(v_src)` 仍输出 `confirmed p_src`；`custody.status('p_tgt')` 的墓碑 `templates_deleted=0`，`status('p_src')` 仍 `tombstoned=False, person_status=active`。
  - 拆分：`POST /api/social/split {'merge_event_id': 'evt_432e1cf13fb1'}` 返回 200、快照恢复 `p_src` active，但 `sync_with_ledger` 对该 `person.split` 返回 `outcome=ignored`，`p_tgt`/`p_src` 两边模板均仍 `active=1, quarantined=0`（契约要求拆分时涉及模板隔离待重新确认）。
  - 对照：直接 `store.merge_persons(['p_src2'],'p_tgt', writer='owner')` + `sync_with_ledger` 能正确搬移模板（`moved_templates` 非空）；问题是提案路径与级联删除未覆盖。
- **最小修复建议**：
  1. 让 `sync_with_ledger` 处理 `proposal.decided` 中 `decision=accepted, kind=merge`：从投影/决定事件取得 `source_ids`、`target_id`（含 `corrected_value` 目标），复用 `person.merged` 的搬移/隔离逻辑；同步处理由该合并产生的 `person.split`（接受 `merge_id`、合并事件 id、决定事件 id 均可查询）。
  2. 更稳妥的是在账本层把接受合并显式落为 `person.merged` 事件（或提供统一投影查询），避免下游只认账本事件时漏掉“投影内合并”。
  3. `person.deleted` 的声纹清理以删除后的快照 `status=deleted` 人物集合（含合并链级联）为准，删除所有相关 `.npy`、模板和同意；`_notify_voiceprints` 不应静默吞异常，至少返回/记录清理失败并使删除响应可审计。
- **是否阻塞验收**：**是**。

### B-2（Blocker，阻塞验收） `/api/social/*` 在默认回环免认证配置下对所有 Origin 开放 CORS，任意网页可读取社交档案并执行 owner 写入/删除

- **设计条款**：§2（主人是最终裁决者，纠正/同意/删除须由主人明确操作）、§7.1（通话识人需明确开启与告知，拒绝者不建模板）、§9（权限边界由代码强制）。
- **位置**：`runtime/fish_runtime/lifekernel/standalone_webchat.py:2306-2320`（所有响应 `Access-Control-Allow-Origin: *`，`OPTIONS` 放行任意 Origin 的 `POST` + `Content-Type`）；`standalone_webchat.py:2382,2516`（只调用 `_bridge.gate`）；`runtime/fish_runtime/lifekernel/bridge_api.py:58-80`（`gate` 在默认模式对 `127.0.0.1/::1/localhost` 直接放行，无 token）；`standalone_webchat.py:2385-2394,2519-2536` 把 `/api/social/*` 路由到 `http_api.py`；`social/http_api.py:172-183,866-1330` 的所有 owner 写入没有独立的 CSRF/Origin 校验。
- **问题**：浏览器中任何第三方页面都可以向 `http://127.0.0.1:<port>/api/social/*` 发起跨源 `fetch`。由于默认回环来源免 token 且响应带 `ACAO: *`，第三方脚本不仅能读取整棵人物/关系/称呼/锁/提案快照，还能以服务端硬编码的 `writer='owner'` 修改称呼、确认/拒绝提案、合并/删除人物、撤销同意与删除声纹。这不是“主人明确确认/纠正”。
- **真实复现**：`$py .out/social-review/probe6.py`（真实 `ThreadingHTTPServer`，临时 `LYSMOR_DATA_DIR`，随机端口，无 `FISH_API_TOKEN_REQUIRE`）。
  - `OPTIONS /api/social/address`，`Origin: https://evil.example` → `204`，`Access-Control-Allow-Origin: *`，`Access-Control-Allow-Headers: Content-Type`。
  - `POST /api/social/address`，上述恶意 Origin，无 token → `200 ok=true`，`resolved.direct` 变为 `被网页改称呼`，响应仍带 `ACAO:*`。
  - `GET /api/social/snapshot`，`Origin: https://evil.example` → `200`，`ACAO:*`，返回完整快照。真实 HTTP 临时目录还复现了跨站 `POST /people`、`claims`、`retract`、`delete` 全部成功。
  - 对照：同进程内伪造 `writer/authority/by` 返回 403（`probe1.py`）；这说明身份字段校验有效，但无法阻止跨站请求以默认 owner 身份执行。
- **最小修复建议**：对 `/api/social/*` 禁止 `ACAO: *`（仅允许应用自身精确 Origin 或在无 Origin 的本机工具请求时校验 `X-Fish-Token`/Bearer）；对 owner 写操作强制要求 token 和自定义 CSRF 头（即使回环），默认 `FISH_API_TOKEN_REQUIRE` 不改变社交写端点的认证要求；至少对 `GET` 返回的隐私数据也做 Origin/认证限制。不要依赖回环地址作为授权边界。
- **是否阻塞验收**：**是**。

### H-1（High，阻塞验收） 隐私删除后 `/api/social/events` 仍泄漏被删者姓名/备注/证据；声纹墓碑保留自由文本 reason

- **设计条款**：§5.3（隐私删除只留最小审计或墓碑，不对模型回放已删除内容）、§6（人物志时间线与证据）、§9；契约 §2.1 `person.deleted`（读快照只留 `{id, status, deleted_at, merged_into}`，不再含姓名/认识/证据/称呼）。
- **位置**：`runtime/fish_runtime/lifekernel/social/http_api.py:432-446`（`_event_touches_ids` 只遍历 payload 中“整值等于被删人物 id”的字符串）；`http_api.py:717-729`（全局 `/events` 用该函数过滤）；`http_api.py:454-467`（单人物 timeline 同样过滤）。`proposal.decided` 的 payload 只有 `proposal_id/decision/note/corrected_value`，`claim.retracted`/`claim.staled` 只有 `claim_id/reason`，均不包含被删 `person_id`，因此漏过滤；`snapshot.py:456-459` 删除提案投影，但原始账本事件按设计保留用于审计，读 API 必须另行脱敏。声纹墓碑：`voiceprints.py:2341-2352` 把 `payload.get('reason')` 与 `ledger_event_id` 等写入 tombstone，`http_api.py:785-796` 经 `/api/social/voiceprints/<pid>` 返回。
- **问题**：快照/人物详情/提案/声纹状态本身的最小墓碑基本正确，但 `/api/social/events` 可返回 `proposal.decided.corrected_value`（接受提案时 owner 修正后的姓名）、`proposal.decided.note`、`claim.retracted.reason` 等直接包含被删者敏感内容的事件；声纹墓碑中的 `reason` 可为删除时输入的自由文本（可能含姓名）。
- **真实复现**：`$py .out/social-review/probe3.py`、`probe6.py`、`probe_tomb.py`。
  - 创建 `p_target`；`propose_claim` 后 owner `decide_proposal(... corrected_value='隐私秘密姓名乙', note='包含秘密备注')`；再写 learned claim 并 `retract_claim(reason='涉及隐私秘密姓名乙')`；HTTP `POST /people/p_target/delete` 返回 200 且快照 tombstone 只有 4 个键、`SNAPSHOT_LEAK=False`。
  - `GET /api/social/events?limit=500` 返回 7 条；JSON 含姓名：seq 8 `kind=proposal.decided` 的 `payload.corrected_value` 与 `payload.note`、seq 10 `kind=claim.retracted` 的 `payload.reason`；`GET /api/social/events?person_id=p_target` 则为空且人物 detail 为最小 tombstone。
  - 真实 HTTP 临时目录（`probe6.py`）：`POST /people` → `/claims` → `/retract`（`reason='不要保留隐私测试人'`）→ `/delete` 后，`GET /api/social/events?limit=500` 仍 `leak_name=True`。
  - `probe_tomb.py`：目标被删除后 `custody.status('p_tgt')['tombstone']` 仍含 `reason='删除目标丙'`（含姓名），并暴露 `templates_deleted=0`（源模板仍在，见 B-1）。
- **最小修复建议**：在 HTTP 读模型构建“被删实体脱敏视图”：根据投影/账本关联关系识别涉及 `deleted` 人物的 `proposal.decided`、`claim.retracted`、`claim.staled` 以及其 `evidence/basis/note/reason/corrected_value`，整条不返回或对所有自由文本做不可逆脱敏；删除人的墓碑不得保留含 PII 的 `reason`（只保存 `deleted_at` 与必要不含内容的计数）；为上述事件种类补删除后回归测试。
- **是否阻塞验收**：**是**（隐私删除核心条款）。

### H-2（High，阻塞验收） owner 只改 direct 或只改 relation 后旧 intro 继续生效并进入 prompt；Node 与 Python 行为不一致

- **设计条款**：§4（主人最新明确纠正 > 预设；称呼/介绍/关系分离；不把冲突叫法说死；旧默认不应继续生效）、§6（按确定度注入）；契约 §3.1 `resolved` 与优先级。
- **位置**：`runtime/fish_runtime/lifekernel/social/snapshot.py:337-373`（`_apply_address_set` 只追加新 address，不 supersede 同 addressee 旧 address，`intro=None` 不清除旧 intro）；`runtime/fish_runtime/lifekernel/social/resolve.py:74-97,116-127`（intro 从所有 active address 中挑“有非空 intro 的最新 owner confirmed 记录”，owner 新记录 intro 为 null 时回退旧 preset intro；relation 更新不使 intro 失效）；`resolve.py:169-183` 仍把该旧 intro 放进 `resolved`。
- **位置（消费方差异）**：`runtime/fish_runtime/lifekernel/mood_prompt_core.py:140-163`（只在 `ctx['direct'] in intro` 时隐藏 intro；relation 变更后 direct 仍在 intro 中故仍展示）；`code/webchat/standalone_server.py:134`、`code/video/server.py:918` 同样只在“direct 不在 intro”时隐藏；`dsh-plugin/lysmor-companion/src/social.js:468-486` **完全没有该一致性判断**，`resolved.intro` 非空就无条件输出“介绍：…（确定）”。
- **问题**：owner 只把直接称呼改为“小澈”而不提供新 intro 时，`resolved.intro` 仍是旧 preset 的“这是阿澈，我的家人”，且 `intro_certainty=confirmed`；Node 动态人物段同时输出“介绍：这是阿澈，我的家人（确定）；称呼：小澈（确定）”。owner 把关系改为 friend 时，Python 与 Node 都输出“关系：朋友（已确认）”与“介绍：这是阿澈，我的家人（已确认）”自相矛盾。旧姓名/旧关系继续进入真实 prompt；owner 也无法通过 HTTP 显式清空 intro（`_post_address` 的 `_opt_str` 把空字符串变为 None，且 `address.set` 至少要 direct/intro 之一）。
- **真实复现**：`$py .out/social-review/probe2.py`、`probe7.py`；`node .out/social-review/probe_node.mjs`。
  - 临时根执行 `migrate_from_legacy` 后，HTTP `POST /api/social/address {direct:'小澈', intro:null, layer:'confirmed'}` 返回 200，`snap['resolved']['self>p_owner']`：`direct=小澈, relation=家人, intro=这是阿澈，我的家人, intro_certainty=confirmed`。
  - `st.add_relation(... kind='friend', layer='confirmed', writer='owner')` 后 `resolved` 为 `direct=阿澈, relation=朋友, intro=这是阿澈，我的家人`；Python `mood_prompt_core.render_owner_block()` 与 `code/webchat` 渲染都包含“关系已经确认：朋友”与“向别人介绍时可以说：「这是阿澈，我的家人」”。
  - Node `renderRelevantPeople(snap_stale,{text:'你好'})` 输出：`- 阿澈（当前用户/主人）[确定]：介绍：这是阿澈，我的家人（确定）；称呼：小澈（确定）；关系：朋友（确定）`；`lib/social.js` 输出一致（节点构建产物也是旧逻辑）。
- **最小修复建议**：把 direct/intro 作为**字段级最新 owner 记录**解析：一旦 owner 对某 addressee 有 confirmed address，旧的 preset/older owner 记录不得为缺失字段（尤其 intro）兜底；或在 `set_address` 接受 direct-only 时明确 supersede/清空旧 intro（并提供 `intro:null` 的显式清除语义）。owner 修改 relation 时应使依赖旧关系措辞的 intro 失效或提示需同步更新。Node `personRenderBlock` 至少与 Python 共享同一“关系/称呼一致才展示 intro”的规则；消费方从解析器拿已清理结果，避免各写一套判断。
- **是否阻塞验收**：**是**。

### H-3（High，阻塞验收） 未迁移旧人格文本在 `standalone_webchat`/Node 稳定前缀原样泄漏旧关系/“老爸”；清洗器仍留下“或者老爸。”残余

- **设计条款**：§4（模板/人格稳定前缀不再断言阿澈是谁、怎么称呼；默认爸爸/老爸不再出现在任何消费方；旧部署无快照必须中性降级）、§6、§9；契约 §4（无快照时消费方必须降级中性，不得回退旧爸爸/老爸默认，也不得把人物断言写死）。
- **位置（原样泄漏）**：`runtime/fish_runtime/lifekernel/standalone_webchat.py:250-278`（`_persona()` 直接读 `identity.txt` 原文），`500-505,679-690,728-739` 直接拼入 `system`；`dsh-plugin/lysmor-companion/src/persona.js:136-140` 直接读 `identity.txt` 原文，`173-193` 原文输出“## 身份”；只跳过 `identity_anchor.txt`，未处理旧 `identity.txt` 内的关系/称呼断言。
- **位置（清洗器残余）**：`runtime/fish_runtime/lifekernel/social/seed_defaults.py:463-490`（`_sanitize_line` 按逗号切分，只丢弃命中 owner_ref 的从句；“平时她会叫阿澈爸爸，或者老爸。”中第二从句“或者老爸”不含 owner_ref，原样保留并补回句号），`493-517`、`seed_defaults.py:557-622`（迁移/清洗写回时保留残余）；`code/webchat/standalone_server.py:90-104,152-210` 与 `code/video/server.py:871-889,948-967` 调用同一清洗器，因此真实 prompt 仍可出现“老爸”。
- **问题**：任何未迁移/未重清洗的旧部署都有两份真实入口把旧关系与“阿澈…爸爸/老爸”直接注入稳定前缀；即便经过新清洗器，`code/webchat` 与 `code/video` 的真实 prompt 仍保留“或者老爸。”这一旧称呼字面量。Node 人格卡测试只把旧断言放进 `identity_anchor.txt`，`identity.txt` 用的是干净文本，因此未发现此问题。
- **真实复现**：`$py .out/social-review/probe7.py`、`probe_webpersona.py`、Node 夹具 `.out/social-review/oldpersona/state/persona/identity.txt`。
  - 旧文本：`小满是一个虚拟女孩。\n阿澈是她的家人，也是她的主人。\n平时她会叫阿澈爸爸，或者老爸。\n她要尊重用户的边界。`（无 social 账本）。
  - `standalone_webchat._self_persona()` 返回原文（含“阿澈…家人”“爸爸”“老爸”）；`renderPersonaCard(readPersonaCard({repoRoot: oldpersona}))` 的 identity 原文含全部旧断言，探针 `leaks=true`。
  - `code/webchat` 的 `persona_text` 经 `sanitize_self_persona_text` 后正文为 `小满是一个虚拟女孩。\n或者老爸。\n她要尊重在意的人的边界。`，`LEAK_LAODA=True`；解析出的 facts 还把 `owner_direct_address='爸爸'`。
- **最小修复建议**：
  1. 在所有提示词入口（Python standalone_webchat、Node persona.js，及任何其它读 `identity.txt` 的消费者）读取时执行同一版 self-only 清洗，或让迁移/启动阶段先落盘清洗结果并使无 schema=1 社交快照的旧数据直接中性降级；Node 不要信任未清洗的 `identity.txt`。
  2. 扩展 `_sanitize_line`：当一句因 owner 关系/称呼被丢弃后，后续以“或者/或/也叫/又叫/平时叫…”开头的并列称呼从句、以及裸“爸爸/老爸/父亲…”别名片段也应丢弃或泛化；清洗后断言不再含独立“爸爸/老爸”字面量；补多从句旧人格测试并同步到 `code/video` 与迁移写回。
  3. 同步更新旧的注入观测脚本/测试（`dsh-plugin/lysmor-companion/tests/measure-injection.mjs` 仍要求“## 关系锚点 … 阿澈”，与实际新契约不符）。
- **是否阻塞验收**：**是**（真实 prompt 与旧部署中性降级明确违约）。

### H-4（High，阻塞验收） 通话确认升格初识声纹后原初识人物卡仍 active，形成重复人物且旧观察不迁移

- **设计条款**：§7.1、§7.3（新声音先初识卡；升格为已确认人物由主人确认；同一通电话重听归同一卡、不应新建重复人物）、§5.3（合并/拆分需主人确认，原卡与证据不能丢）、§9。
- **位置**：`runtime/fish_runtime/lifekernel/social/call_voice_session.py:1843-2000`（`confirm_speaker` 在 1897-1915 把模板 `custody.bind(tid, person_id)` 改绑到目标，1944-1956 清空缓冲并更新内存入口；从未对 `old_pid` 的原初识人物执行合并/归档/证据转移）；`voiceprints.py:1955-2004`（`bind` 只修改 template 的 `person_id/bind_status`，不触碰社交账本人物）；`call_voice_session.py:1772-1798`（先前观察写入 `old_pid` 的 learned claim）。
- **问题**：主人确认“初识的客人”其实是 `p_owner` 后，模板移到 owner，后续标签正确，但初识人物卡仍 `status=active, provisional=true`，保留旧名字和此前录音转写的 learned 观察，社交人物数和提示词相关人物中出现重复；旧观察永远不会随升格迁移。
- **真实复现**：`$py .out/social-review/probe8.py`（真实 `SocialStore` + `VoiceprintCustody` + `CallVoiceSession`，合成向量仅作为输入）。
  - 新声音 `NEW` 在 cluster `B` 两段合格后自动建初识卡 `p_4f84e8dbf363`（display `初识的客人`，模板 `vt_277...`），第二段带 `observation='今天声音有点沙哑'` 写入旧卡 `recent`。
  - `confirm_speaker('B','p_owner',by='owner')` 返回 `ok=True, bound_template_ids=[vt_277...]`；确认后快照人物为 `[('p_4f84e8dbf363','active',True,'初识的客人'), ('p_owner','active',False,'阿澈')]`，旧卡 `current` 仍有 `recent='今天声音有点沙哑'`；`custody.status(old).template_count=0`，`custody.status('p_owner').template_count=2`；`match(NEW)` 为 `confirmed p_owner`。
- **最小修复建议**：在 `confirm_speaker` 中检测 `old_pid != person_id` 且旧人物为初识卡/仅由该通话建立时，由 owner 权威把旧卡合并进目标（例如 `store.merge_persons([old_pid], person_id, writer='owner', basis='owner_confirmed_in_call')` + 临时模板先/后迁移，确保观察 claim 投影到目标、旧卡状态 `merged`）或至少将旧卡归档并把可转移观察写到目标，不能留下 active 重复卡；补充断言确认后 `persons_active` 不增加、旧卡 `merged/archived`、观察与模板都归目标。
- **是否阻塞验收**：**是**（核心通话升格路径产生重复档案/证据丢失）。

### H-5（High，阻塞验收） 通话告知同意为全局 `person_id=None` 且可无限复用；全局拒绝不撤销旧全局同意，仍可 enroll

- **设计条款**：§7.1（默认关闭；告知当前通话参与者，参与者可拒绝；拒绝者不建声纹模板）、§7.3（错误匹配立即隔离/重新采集）、§9（未获授权参与者不产生持久声纹）；契约 §5 同意与 scope。
- **位置**：`runtime/fish_runtime/lifekernel/social/voiceprints.py:372-388`（`_consent_authorizes` 把任何 `notice` 方法视为可 `enroll`，即使 scope 未含 `enroll`）；`1018-1045`（`_select_consent` 对任意 `person_id` 都回退到任意全局 `person_id=None` 同意，无通话/session/有效期绑定）；`1212-1268`（`record_consent` 仅在 `pid is not None` 时撤销旧正向同意，全局 `None` 的拒绝不撤销旧全局正向同意）；`call_voice_session.py:667-708`（`_ensure_consent` 以 method/notice_ref/version/scope 的 sha1 作固定 event_id、`person_id=None` 写全局 `no_objection/room_notice` 同意，后续同策略通话复用同一 consent 记录）。
- **问题**：一次“call-1 的告知不反对（scope=enroll）”记录后，任意后续时间、任意未出现在该通话的 `person_id` 都可用它 enroll 并匹配；记录的 `notice_ref/session_id` 仅作元数据，不参与授权校验，也不校验有效期。owner 再记录全局 `denied` 不但不能撤销旧正向同意，`_select_consent` 仍会挑中旧正向同意继续 enroll；scope 为 [`enroll`] 的告知同意也会因 notice 判定绕过对 `enroll` scope 的检查（`record_consent`/`enroll` 不要求显式 consent_id 时）。
- **真实复现**：`$py .out/social-review/probe5.py`、`probe10.py`。
  - `record_consent(None, status='no_objection', method='in_call_notice', scope=('enroll',), notice_ref='call-1')` 后，`enroll('p_stranger_never_on_call', ..., writer='owner', status='confirmed', bind='owner_confirm')` 成功（`consent_id=vc_9c...`），随后 `match` 输出 `confirmed p_stranger_never_on_call`。
  - `record_consent(None, status='no_objection', method='room_notice', scope=('enroll',), notice_ref='call-A')`，再 `record_consent(None, status='denied', method='room_notice', scope=('enroll',), notice_ref='call-A')`；`enroll('p_victim', [1,0,0])` 仍成功，使用旧同意 `vc_77fb...`；`status('p_victim')['consent_status']='granted'`。
  - 对照：按人中 `revoke_consent(consent_id)` 后匹配被排除（现有测试与 `probe` 代码路径正常）；问题是全局/跨通话告知策略没有绑定或可撤销语义。
- **最小修复建议**：把 call-level notice 同意绑定到一次通话/参与者名单（至少 `(session_id, notice_ref, participant/person_id)` 或短期 `valid_until` 且可校验 `notice_ref`），不允许 `person_id=None` 的告知同意作为任意既有 `person_id` 的默认 enroll 授权；对新初识卡需来自当前会话+当前临时群组，并确保拒绝者/全局 `denied` 能撤销同名 notice 历史同意（或保存 per-person 拒绝阻止匹配）；`_consent_authorizes` 不应仅凭 method 绕过 `enroll` scope。补充跨通话复用、全局拒绝、scope 缺失三类测试。
- **是否阻塞验收**：**是**。

### M-1（Medium，不单独阻塞但验收前应修） 声纹 `match()` 接受 `channel` 却不按信道过滤，跨信道模板仍可 `confirmed`

- **设计条款**：§3.4/§7.2（“与保管区同模型、相近信道的模板比较”；多设备/环境模板按信道沉淀）。
- **位置**：`runtime/fish_runtime/lifekernel/social/voiceprints.py:1614-1628` 的 `match` 调用 `_score_candidates(state, query, model, version)` 不传 `channel`；`_score_candidates` 1517-1561 只过滤 model/version，不做 `_channels_compatible`。`channel` 只在 `consider_update`（1826-1828, 1862-1863）和 CallVoiceSession `_maybe_auto_update` 预检查/缓冲中使用。
- **真实复现**：`$py .out/social-review/probe5.py`：`enroll('p_a', [1,0,0,0], channel='phone')` 后 `match([1,0,0,0], channel='headset', thresholds={0.9,0.2})` 返回 `decision=confirmed, person_id=p_a`，而唯一候选 `channel=phone`（响应的 `channel` 字段却回显查询参数 `headset`）。
- **最小修复建议**：`_score_candidates` 接收 query `channel`，对 `channel is not None` 只保留 `_channels_compatible(rec.channel, channel)` 的模板（并明确 `default` 是否通配）；补 phone/headset 隔离、缺 channel 默认、跨信道不更新测试。
- **是否阻塞验收**：否（建议纳入本轮修复）。

### M-2（Medium，不单独阻塞） `CallVoiceSession.process_utterance` 在返回即时标签前同步执行 enroll/自动更新，违背“即时与沉淀分离、异步不拖慢通话”

- **设计条款**：§7.2 第 3 点（即时通道只取当次标签、不拖慢当前回应；建档、更新模板与写入账本在通话中或通话后异步完成、失败不阻塞）。
- **位置**：`runtime/fish_runtime/lifekernel/social/call_voice_session.py:1295-1297`（confirmed 后同步调用 `_maybe_auto_update`）、`1680-1754`（同步 `custody.consider_update`）、`1643-1656`（新声音同步 `custody.enroll`），最后才在 1407-1420 组装返回；`flush_pending` 注释 2125 也明确“Processing is synchronous”。
- **真实复现**：`$py .out/social-review/probe8.py` 末尾把 `custody.consider_update` 包一层 `time.sleep(0.35)`，`process_utterance` 总耗时 `0.369s`（正常毫秒级），且返回时已同步完成 `updated=True`；即调用方的即时标签被持久化 IO/文件锁阻塞。测试 `test_update_failure_does_not_affect_immediate_label` 只验证异常不改变标签，不验证延迟/异步分离。
- **最小修复建议**：将新卡建档、enroll、自动更新和观察/claim 写入放入独立 worker/线程/队列（或由调用方在返回即时标签后 `flush_pending`），保证 `process_utterance` 返回不等待 custody 写锁；失败记录异步状态且不影响通话。补慢磁盘/锁等待探针。
- **是否阻塞验收**：否（但若直接接入实时通话路径，会阻塞通话，需在接入前修）。

### M-3（Medium，不单独阻塞） 合并后源人物 owner 纠正锁未投影到目标，preset 可在目标写回旧值

- **设计条款**：§2.3 纠正锁定（主人纠正过的字段立即生效并锁定，非 owner 不能改回）、§3.3、§5.3（合并可重放且不能丢纠正）；契约 §2 纠错锁定。
- **位置**：`runtime/fish_runtime/lifekernel/social/snapshot.py:268-274`（lock key 用原始 `subject_id`）；`405-421`（`_apply_person_merged` 不重映射锁）；`830-836`（只过滤 deleted lock，输出仍按源 id）；`851-864`（claims 聚合到 effective target）。`runtime/fish_runtime/lifekernel/social/authority.py:327-334`（`validate_claim_recorded` 只查 `lock_key(subject_type, subject_id, field)`，不沿合并链查 effective target 的锁）。
- **真实复现**：`$py .out/social-review/probe_lockmerge.py`（临时根）：`p_s.record_claim formal_name='源纠正名' layer=confirmed writer=owner` 建立 lock；`p_t` 无 formal_name；`merge_persons(['p_s'],'p_t',writer='owner')` 后 snapshot `current.formal_name='源纠正名'`，locks 仅有 `person:p_s:formal_name`；随后 `record_claim('person','p_t','formal_name','预设旧名',layer='confirmed',writer='preset')` **成功**，snapshot `p_t.current.formal_name='预设旧名', writer=preset, seq=5`。对照：直接写 `p_s` 会被 lock 拒绝。
- **最小修复建议**：合并投影时把源人物匹配字段的 owner lock 同步投影/重映射到 effective target（记录来源链，拆分时还原），或在 authority 校验 confirmed 写入前按 effective_id 检查源/目标的锁并拒绝 preset 不同值；增加“锁定源合并到无锁目标后 preset 重跑”的权威测试。
- **是否阻塞验收**：否（preset 为内部初始化通道；但契约明确要求 lock 权威，建议修）。

### M-4（Medium，不单独阻塞） `/people/:id/update` 修改 display_name 不更新 formal_name/resolved 也不产生锁，旧姓名继续进入称呼/关系解析

- **设计条款**：§2.3（主人可确认/纠正正式姓名、称呼并留下锁定）、§4（主人最新纠正优先、旧值不再采用）、§6。
- **位置**：`runtime/fish_runtime/lifekernel/social/http_api.py:900-928`（`update` 只 patch `display_name/aliases/notes`）；`runtime/fish_runtime/lifekernel/social/ledger.py:369-371` 与 `snapshot.py:155-174`（只改 `display_name` 并标 `owner_touched`，不改 `formal_name` claim、address direct/intro、resolved 或 locks）。
- **真实复现**：`$py .out/social-review/probe10.py` 第 3 节：创建 `p_x`，owner 设 `formal_name='旧名'`、address direct=`旧名`/intro=`这是旧名`，然后 `update_person('p_x', {'display_name':'新名'}, writer='owner')`；结果 `display_name='新名'`，但 `current.formal_name='旧名'`、`resolved.direct='旧名'`、`resolved.intro='这是旧名'`。Node 用新名显示人物标题，而 prompt 的称呼/介绍仍是旧名，且没有 lock 记录覆盖这次“改名”。
- **最小修复建议**：明确产品语义并统一：编辑 display_name 时同步更新 confirmed formal_name（产生 owner lock）与未显式覆盖的称呼/intro，或 UI 将“显示名”和“确定称呼/介绍”拆开并阻止误导；无论哪种，`resolved` 与页面展示不得继续把旧名当确定事实。补 HTTP 改名后 prompt/resolved/锁断言。
- **是否阻塞验收**：否（但会造成明显身份矛盾）。

### M-5（Medium/Low，不单独阻塞） Node 相关人物注入仍会把数字型软字段 `closeness` 原样塞给模型

- **设计条款**：§5.2（亲疏等数值可保留为摘要，不替代叙述与证据）、§6（按需注入确定度标记，不暴露内部原始数值）；实现测试的意图也是“不把原始数值塞给模型”。
- **位置**：`dsh-plugin/lysmor-companion/src/social.js:522-544` 只跳过 `relationship_metrics`，其余 `current` 字段经 `formatClaimValue` 会把数字原样拼接；`FIELD_LABEL` 26-38 含 `closeness: 亲疏`。
- **真实复现**：`node .out/social-review/probe_node_numeric.mjs`：快照中 `closeness={value:0.87, layer:'learned'}` 时输出 `亲疏：0.87（她的认识）`，`has_numeric_closeness=true`，同时仍正确跳过 `relationship_metrics`。
- **最小修复建议**：对内部数值字段（至少 `relationship_metrics`、`closeness` 及任何数字值）不在人物提示词段输出原始数字，映射为定性描述（如“较亲近”）或只输出叙述/不进提示词；补数字软字段不注入测试。
- **是否阻塞验收**：否。

---

## 已独立验证符合的设计条款（实跑命令与结果）

1. **测试基线**：`$py -m unittest discover -s tests -p 'test_social_*.py'` → **Ran 145 tests ... OK**；`node --test dsh-plugin/lysmor-companion/tests/social-*.test.mjs` → **17 pass, 0 fail**。注意这些测试不覆盖下列核心回归，不能据绿色判定通过。
2. **权限字段/通道（§2）**：`$py .out/social-review/probe1.py`：HTTP 传 `writer='self'`、`writer='self'`(authority) / `by='self'` → 403；self 调用 `decide_proposal` → `AuthorityError: self cannot decide proposals; only owner can`；owner 以 `corrected_value` 接受提案后 `formal_name` 更新且生成 lock；之后 preset 写回同字段 → `AuthorityError: preset cannot overwrite owner correction lock...`；self 相反证据仅保留为 pending proposal，不进入 `current`。`probe4/5` 中 owner 删除后旧提案均已从快照 proposals 删除，重新 `decide_proposal` 抛 `NotFoundError`。
3. **账本与确定性重建（§3.2）**：`$py .out/social-review/probe9.py`：4 个独立 Python 子进程各追加 15 条 learned claim（共 60 条 + 5 条迁移 = 65 事件），`seqs == 1..65`、id 全唯一、snapshot revision=65；再次 `rebuild_snapshot()` 字节完全一致。损坏测试：向临时账本加 `{broken json` 后 `store.events()` 抛 `ValidationError`，`resolve_address` 返回 `neutral=True, text='对方'`（不崩溃）。Python `read_snapshot()` 对缺失/手改快照从账本重建的逻辑在 `tests/test_social_ledger.py:test_tampered_or_missing_snapshot_is_rebuilt_from_ledger` 实际临时目录通过（已审代码 `ledger.py:542-565`）。
4. **隐私快照/人物详情/提案最小化（§5.3，部分通过）**：`probe2.py`/`probe3.py`：删除后 snapshot 人物仅 `{id,status,deleted_at,merged_into}`，`SNAPSHOT_LEAK=False`；`/api/social/people/<id>` 返回最小 tombstone；`/api/social/proposals?status=all` 不再含被删者；`/api/social/events?person_id=<deleted>` 返回空；旧提案 re-accept `NotFoundError`；删除后 `.npy` 在直接删除路径被移除（`probe5.py` 第 D 节 `NPZ_BEFORE=True → NPZ_AFTER=False`，`match` 变 `unknown`）。**但全局 `/events` 与声纹墓碑 reason 仍泄漏，见 H-1/B-1。**
5. **声纹基本边界（§3.4/§7）**：现有 `tests/test_social_voiceprints.py`（真实临时目录）通过：未同意 enroll 抛 `ConsentError` 且不落向量；仅 float32 `.npy` 向量、无原音频；model/version 严格隔离；无 calibration 时 `match` 返回 `uncalibrated` 且不创建 `calibration.json`；score>=threshold 且 margin>=margin_threshold 才 confirmed，否则 ambiguous/unknown；撤销同意后模板不参与匹配且 `auto_learn_allowed=False`；坏质量/坏样本/信道不符的 `consider_update` 拒绝且不降级旧模板；`reject` 隔离后旧模板不复活；`unbind`、`rollback`、直接 merge 搬移模板、split 隔离模板的既有测试均通过；状态/响应不返回向量（`_sanitize_voice` 与状态字段检查）。**提案合并路径、全局同意与跨信道 match 见 B-1/H-5/M-1。**
6. **打包/迁移排除声纹与保留账本（§3.2/契约§4）**：`$py .out/social-review/probe9b.py`：源含 `events.jsonl`、`snapshot.json`、`voiceprints/custody.jsonl`、`voiceprints/templates/t1.npy`，导出包条目仅 `manifest.json, state/persona/identity.txt, state/social/events.jsonl, state/social/snapshot.json`（无 voiceprints）；导入目标 `has_social_events=True, voices_dir_exists=False`。`tests/test_social_config_integration.py` 的迁移/`commit_migration`/`save_identity` 幂等测试通过（`test_existing_target_ledger_is_not_overwritten`、`test_second_save_does_not_roll_back_owner_correction` 等）；`migrate_from_legacy(apply=True)` 非空账本跳过。
7. **称呼模板默认字面量清理（§4，新生成源通过，旧文本/清洗有残余）**：在 `runtime/`、`code/`、`setup/`、`dsh-plugin/lysmor-companion/src/` 搜索 `爸爸|老爸|父亲节|我的家人|叫用户|称呼用户`：生产源码仅剩 `social/` 内的关系词表/清洗词表/迁移默认 intro 等语义映射，`runtime`/`code`/`setup`/插件 src 的提示词模板无“爸爸/老爸”；`tests/test_social_prompt_address.py:test_source_has_no_default_address_literal_anywhere` 通过。`tests/test_social_prompt_runtime.py` 验证 `standalone_webchat._reply/_stream_reply` 同装配，且 `prompt_address` 验证 owner 改名/中性降级/无快照/旧关系提示词（在干净数据下）通过。**但旧 `identity.txt` 与清洗残余见 H-3。**
8. **Node 快照读取/降级/按需（§4/§6）**：`node .out/social-review/probe_node.mjs` 及 `node --test ...` 17 项通过：缺失/损坏/旧 schema 返回 `{ok:false}` 且 `renderRelevantPeople` 返回空/中性，不抛错；只取 owner+本句提到+一跳关系，`limit` 生效，不输出 proposed、不明示确定；`relationship_metrics` 原值不注入；`readSocialSnapshot()` 真实读取临时根输出 `ok:true, revision:11, owner:'阿澈'`；mtime/size 缓存更新测试通过；`personaSocialContext` 只返回 self/owner 中性信息。
9. **通话会话未接线前的单测行为（§7 局部）**：`tests/test_social_call_voice_session.py` 20 项通过（真实 store/custody，合成 embedding）：默认 `enabled=False` 零写入；无有效 policy fail-closed；撤销/未同意 scope 不 enroll/不更新；opt-out cluster 零持久化；坏片段/混信道/不一致样本不建卡不污染；未校准不确认不自动更新；owner-only `confirm_speaker/reject_speaker`（self/agent 抛 `AuthorityError`）；音频字段拒绝且落盘文件无音频后缀/字节；`end_session/discard_pending` 清内存不删除已持久化。**上述测试未覆盖确认后的旧初识人物卡残留（H-4）与同步阻塞（M-2）；且这些是合成向量，不是实际通话管线。**
10. **维护/抽取降级到提案（§5）**：`tests/test_social_maintenance.py` 通过（真实临时 store）：恶意 extractor 传 confirmed/learned/person.merged 等被降级为 `proposed` 或拒绝；self `record_self_meeting` 只能写 provisional 卡与 soft learned（硬字段拒绝）；`update_impression` 只允许 soft learned；`decay_and_stale` 只对过期 learned soft 做 stale，不碰 confirmed/关系；`suggest_merges` 只提案不执行；`run_maintenance` 单步失败记录错误不阻断其他步骤；nightly `_run_social_maintenance` 包在 try/except 中，失败不抛主流程（`code/tools/nightly_brain.py:126-143`）。

---

## 测试盲区（假绿来源）

1. **只测直接 `merge_persons()`，未测 owner 接受 `merge.proposed` 的声纹同步**：`tests/test_social_voiceprints.py:test_sync_with_ledger_lifecycle_merge_split_archive_restore_delete_idempotent` 与 `tests/test_social_acceptance_e2e.py:1669-1684` 用 `store.merge_persons(...)`；e2e `test_b` 的提案接受合并只断言 snapshot 与 split 恢复，不检查 custody；因此 B-1 完全漏测。
2. **隐私删除测试只造未接受提案/普通 claim，未造 `proposal.decided`、`claim.retracted`、全局声纹墓碑 reason**：`test_b` 的 `secret_tokens` 检查（`tests/test_social_acceptance_e2e.py:838-867`）中提案仍是 pending、没有接受后 `corrected_value`，所以 `/events` 泄漏 H-1 不被触发。
3. **称呼测试只覆盖 Python prompt 对 direct-only 的隐藏，未检查 `resolved.intro`/Node，也未测只改 relation**：`test_social_prompt_address.py:233-243` 注释明确承认账本仍留旧 intro，但只断言 Python 文本不含；Node `social-persona-section.test.mjs` 夹具的 intro 与 direct 一致，没有 stale/部分更新夹具，故 H-2 漏测。
4. **Node 旧人格测试只把旧断言放 `identity_anchor.txt`，identity.txt 是干净文本**：`tests/social-persona-section.test.mjs:33-34` 未覆盖旧 `identity.txt` 原样注入；seed 清洗测试夹具没有“或者老爸”这类并列别名残留，故 H-3 漏测。
5. **确认升格测试不检查旧初识卡状态/观察归属**：`test_social_call_voice_session.py:531-569` 只断言目标模板/标签/目标 claim，不检查 `store.status()['persons_active']`、旧卡 `status/provisional`、旧卡 `recent`；H-4 漏测。
6. **全局同意测试只断言“可用于新声音”，不测跨人物、跨通话和全局拒绝**：`test_social_voiceprints.py:test_call_level_notice_consent_can_cover_unresolved_new_voice` 与 `test_social_call_voice_session.py` 未覆盖旧全局 consent 被任意 `person_id` 使用及 `denied(None)` 撤销失败；H-5 漏测。
7. **`match()` 的 `channel` 参数没有隔离测试**：`test_model_and_version_are_strictly_isolated` 只换 model/version；`test_auto_update_rejects...channels` 只测更新拒绝，漏了 `match` 主路径；M-1 漏测。
8. **异步/时延没有断言**：`test_update_failure_does_not_affect_immediate_label` 只测异常时标签不变；没有慢存储/锁等待下的耗时上限或“先返回后落盘”测试，M-2 漏测。
9. **合并后的锁与 profile 改名不在测试中**：authority 的 merge/split 测试未组合“源有 owner lock、目标无 lock、preset 写目标”；HTTP update 测试只检查字段/响应，不检查 `resolved`/formal_name/锁；M-3/M-4 漏测。
10. **旧测试更新残留**：`dsh-plugin/lysmor-companion/tests/measure-injection.mjs:128` 仍期望“## 关系锚点 … 阿澈”，与新设计“稳定前缀不含关系锚点”相反；虽不属于 17 个 `social-*.test.mjs`，但属于可被误用的旧观测脚本，应更新/删除或明确标记废弃。

---

## 设计尚未落地/降级的能力（核心 vs 后续阶段）

- **核心已落地且通过独立验证**：唯一 Python 账本 + append-only 文件锁 + 原子快照 + 确定性投影；四类写入者的基本矩阵/owner 锁/提案层；人物/关系/称呼分离与 resolved；迁移/seed/configure 的 self-only 清洗框架与账本幂等；Node 只读按需注入与损坏/旧 schema 中性降级；声纹独立保管区的基本同意/向量/版本/回滚/拒绝/unbind/删除/直接合并同步；维护模块的抽取降级、自述软字段限制、decay、merge 提案与 nightly 非阻断。
- **阶段 4 通话声纹：未接入生产通话链路**：`call_voice_session.py` 是独立库（仅 `tests/test_social_call_voice_session.py` 与新增 e2e 引用；生产代码无 import/实例化）。真实 `code/video/server.py`、插件通话分支仍使用旧的 addressee/speaker `ownerScore` 门控，没有 VAD/ASR/声纹 embedding 提取、说话人聚类、TTS 排除、回放/合成检测或真实通话中的默认关闭开关；`CallVoiceSession` 只接受调用方提供的合成/现成 embedding、quality、duration、cluster，默认 `enabled=False` 只是构造参数，不存在服务端 settings 开关。原始音频/VAD/模型推理未实现；`test_visibility` 的“无音频落盘”仅测试该方法拒绝含 audio/pcm/wav 字段的输入与合成向量测试，不代表真实音频采集链路已接入。
- **真人声纹阈值校准未完成**：仓库无生产 `state/social/voiceprints/calibration.json` 来源与真实同意样本集；`calibrate()` 只在测试用合成样本/显式阈值调用；生产无 calibration 时 match 输出 `uncalibrated`、自动更新 fail-closed（符合设计的安全默认），但因此自动学习在真实环境尚未可用，必须等授权数据校准后再开启。
- **人物志声纹 UI/HTTP 操作入口不全**：HTTP 仅支持 `voiceprints/consent`、`revoke`、`unbind`、`rollback`、`delete`、`sync`（`http_api.py:1196-1269`）；UI 只有记录同意、撤销、解绑、回滚、删除、同步（`standalone_static/social.js:1011-1143,1460-1495`）。`enroll`、`match/试认`、`bind/改绑`、`reject`、`calibrate`、`consider_update` 没有 HTTP/UI 入口；主人无法在人物志登记声纹、试认或把自动学到的初识绑定确认/改绑（只能通过未接线的 Python `CallVoiceSession.confirm/reject` 或直接调用库）。这属于设计 §7.5 的未落地项。
- **自主维护抽取未接入真实对话/记忆源**：`extract_proposals` / `record_self_meeting` / `update_impression` 只有测试直接调用；`code/tools/nightly_brain.py:126-143` 只调用无 `items` 的 `run_maintenance()`，实际运行 `suggest_merges` + `decay_and_stale`，不读 `livingmemory.db`/对话抽取候选；`record_self_meeting` 没有生活事件/通话生产调用。故 §5.1/5.2“对话、生活事件、记忆整理中发现并提案”“小满自主记录遇见/印象”目前是库能力，不是已接线行为。
- **淡忘/沉睡与关系网深化**：`decay_and_stale` 只把超过 max_age 的 learned soft 标 stale，`dormant_candidates` 只返回建议，不写 `dormant_hint`、不改变状态为 sleeping，也不触发主动提起频率降低；状态模型只有 active/archived/merged/deleted，没有 sleeping；归档/恢复仍只有 owner 手动。第三方关系推理/可视化仅基础关系 CRUD，脑图/图数据库仍展示投影（未接写回），符合阶段 5 后续方向。
- **同意过期/时长**：`record_consent`/`VoiceprintCustody` 没有 `expires_at/valid_until` 字段与过期判定；只能显式 `revoke_consent`，不能按时间自动失效。设计没有强制的合同字段，但“同意仍有效”的时间维度只能靠人工撤销（且全局 `None` 拒绝问题见 H-5）。
- **旧 `relationship.json` 兼容状态**：`initiative_engine.load_relationship()` 在无 social 快照/无 events 时仍只读回退旧 `state/relationship.json`（`initiative_engine.py:137-184`）；`fish_seed.write_seed()` 仍把指标写成 `source: social_projection` 的兼容投影（`runtime/fish_seed.py:224-241`），且重跑 seed 虽跳过账本，却仍重写 persona/life_state/traits 等文件（备份后覆盖，非本轮主验但属于 preset 重跑回滚风险）。`chat_context.load_identity_anchor()` 仍保留为未被生产调用的 legacy helper（`chat_context.py:74-86`），旧文件本身没有从磁盘删除；符合“只读兼容/逐步退役”的过渡态，但尚未完成退场。
- **fish_migrate 不迁移声纹保管区**：`MIGRATION_FILES` 仅含 `state/social/events.jsonl` 与 `snapshot.json`（`runtime/fish_migrate.py:195-202`），不迁移 `voiceprints/`；若用户迁移数据根，声纹需重新授权/登记（从隐私角度可接受，但必须在 UI/文档明确，否则旧模板/同意仍留在源目录且目标无提示）。`fishpack` 有意排除声纹（已验证），这是正确隐私默认。
- **Node 对合法但被手改的快照不校验 digest**：Python `read_snapshot()` 会从账本重建并覆盖手改/过期快照；Node `readSocialSnapshot` 只读缓存/校验基本 schema，不校验 digest、也不校验 revision 与 ledger 一致（契约只要求只读降级）。本地篡改场景下 Node 会消费篡改后的有效 JSON，直到 Python 下一次读取修复；属于残余风险。
- **历史测试/审计脚本**：`dsh-plugin/lysmor-companion/tests/measure-injection.mjs:128` 仍断言旧关系锚点；`dsh-plugin/lysmor-companion/tests/social-*` 最新测试虽增加 e2e/call，仍漏上述盲区。

---

## 附：探针文件

所有探针在 `.out/social-review/`（可复跑，使用 tempfile/temp 目录，不写真实 `data/`）：
`probe1.py`（权限/锁/纠正）、`probe2.py`（陈旧 intro/删除快照）、`probe3.py`（隐私 events 泄漏）、`probe4.py`/`probe5.py`（提案合并声纹生命周期、信道、全局同意、删除）、`probe6.py`（真实 HTTP/CORS/Node 实读）、`probe7.py`+`probe_webpersona.py`+`probe_node.mjs`（旧人格/清洗/Node intro）、`probe8.py`（call 确认孤儿卡/同步时延）、`probe9.py`/`probe9b.py`（并发/损坏/fishpack）、`probe10.py`（全局同意拒绝/合并锁/改名）、`probe_node_numeric.mjs`（数字软字段注入）、`probe_tomb.py`（墓碑 reason）、`probe_lockmerge.py`（合并锁）。

---

## 复审（第二轮，2026-12-18）

- 复审角色：`design-reviewer`（仍未修改任何生产代码、测试文件；未运行 git checkout/reset/clean/commit；未安装依赖、未联网；只新增/修改 `.out/social-review/recheck_*` 探针与本报告）。
- 复审对象：第一轮发现修复后的工作树；逐条独立复跑，不以实现代理自述或新增测试通过代替独立验证。
- 实跑环境：`$py` = `C:\Users\Administrator\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\python\python.exe`。
- **第二轮当时结论：不通过**（当时仍有 3 项新的 High 阻塞项：H-6/H-7/H-8；另留 3 项 Medium：M-6/M-7/M-8，2 项 Low：L-1/L-2）。该结论已被第三轮修复复测更新；最终状态见文末“复审（第三轮/最终）”。

### 一、第二轮测试与探针命令（实跑摘要）

1. `$py -m unittest discover -s tests -p 'test_social_*.py'` → **Ran 193 tests in 36.683s — OK**（退出码 0）。
2. `node --test dsh-plugin/lysmor-companion/tests/social-*.test.mjs` → **tests 23 / pass 23 / fail 0**。
3. `node .out/social-review/recheck_libsync.mjs` → **SRC_FILES 49 DIFFS []**（`src` 与 `lib` 逐字节一致）。
4. 独立临时目录探针（全部通过 tempfile/temp root，未触碰真实 `data/`）：
   - `$py .out/social-review/recheck_voice.py`（B-1 声纹合并/拆分/级联删除、H-5 全局同意、M-1 信道、删除后墓碑）。
   - `$py .out/social-review/recheck_core.py`（H-1 events/人物志/提案/墓碑、H-2 direct/relation/intro/clear_intro、M-3 锁、M-4 改名、HTTP 伪造身份、accepted corrected_value）。
   - `$py .out/social-review/recheck_http.py`（真实 ThreadingHTTPServer + 随机端口：B-2 恶意 Origin OPTIONS/GET/POST 各 15 轮、缺 owner 头 15 轮、错误 Host 15 轮、同源成功、真实 HTTP 删除隐私、Node 实读；另发现 H-7）。
   - `$py .out/social-review/recheck_call.py`（H-4 通话确认升格/异步 flush、H-5 通话双 session/per-person 同意/全局拒绝、M-2 慢 consider_update 时延）。
   - `$py .out/social-review/recheck_seed.py`（H-3 Python 清洗/解析、standalone_webchat/webchat/Node 旧身份、合法正式名介绍在 Python 提示词中的实际行为——发现 H-6）。
   - `$py .out/social-review/recheck_seed_ledger.py`、`recheck_seed2.py`（旧多别名文本经 seed_social_ledger 写入——发现 H-8）。
   - `$py .out/social-review/recheck_relmerge.py`（合并后 preset 关系覆盖——发现 M-7）。
   - `$py .out/social-review/recheck_vpraw.py`（删除后声纹 API 与原始 custody 账本 PII 留存）。
   - `node .out/social-review/recheck_node.mjs`（Node stale/legal intro、数字软字段定性化、旧 identity.txt 清洗、无/坏/旧 schema 降级；已修正一次探针输入后复跑：NODE_LEGAL_INTRO_KEPT true）。
   - `$py .out/social-review/probe9.py` 的账本并发/损坏段实跑：CONC_RCS [0,0,0,0] events 65 seq_ok True unique_ids True revision 65；REBUILD_IDENTICAL True；损坏行 CORRUPT_EVENTS_RAISES ValidationError；CORRUPT_RESOLVE_NEUTRAL True（该旧脚本末尾 import fishpack 因旧脚本自身未加 runtime 路径报 ModuleNotFoundError，fishpack 由 probe9b.py 独立复跑）。
   - `$py .out/social-review/probe9b.py`：PACK_NAMES ['manifest.json', 'state/persona/identity.txt', 'state/social/events.jsonl', 'state/social/snapshot.json']（不含 voiceprints）；IMPORT_OK True has_events True voices_dir_exists False。
5. 记录一个未复现的瞬时信号：第二轮首次聚焦运行 170 项（尚未包含并行更新的 acceptance 测试）时，`test_host_must_be_loopback` 第二次 POST 曾报 ConnectionAbortedError: [WinError 10053]；单独复跑该测试 OK，后续 15 轮坏 Host POST 全部得到 403、全量 193 项与 Node 23 项均绿。未将其列为可复现缺陷，仅如实留档。

### 二、第一轮发现逐条复核状态

| 编号 | 第二轮状态 | 独立证据摘要 |
|---|---|---|
| B-1 | **已修复（核心行为通过）**；仅留 L-1 幂等边界 | `recheck_voice.py`：不手工 sync_with_ledger，decide_proposal 接受 merge 后新 VoiceprintCustody.match(A) 为 confirmed p_tgt（非 p_src）；split_merge(dec['id']) 后 unknown、源模板 lifecycle=quarantined, split_pending_owner=True、target 自己的模板仍 confirmed，owner 可 bind 回 p_src；合并后删除 target，两人物均 deleted、.npy 列表为空、match unknown、两墓碑无 reason、重复 sync processed=0 reconciled=[]；corrected_value 重定向 target 也正确迁到 p_t2。 |
| B-2 | **/api/social/* 与 /social* 路径已修复**；存在 H-7 旧端点旁路，故整体不视为关闭 | `recheck_http.py`：恶意 Origin OPTIONS→403、GET /api/social/snapshot→403、POST /api/social/address（带 body）15/15→403，全部无 ACAO/ACAM/ACAH；缺 X-Lysmor-Owner:1 15/15→403；坏 Host 15/15→403；同源+头 POST→200 且改值生效；同源/无 Origin GET→200 无 ACAO；无坏写入；Node 以临时根实读 {"ok":true,"rev":11,"owner":"同源成功称呼"}。**但 /api/prompt-fragment 仍跨源返回 200 + ACAO *，见 H-7。** |
| H-1 | **读路径已修复**；原始账本历史为设计允许的残留风险 | `recheck_core.py`：构造 accepted corrected_value（含秘密姓名/备注）、基于敏感证据的 learned claim + owner retract、claim.staled、pending relation/merge proposal 后删除；SNAPSHOT_SECRET_LEAK False；/api/social/events?limit=500 与 since_seq=0 均 leaks []（该场景 count 7，仅无关旁人+migration 事件）；按 person_id 为空、/people/<id> 最小墓碑、列表、/proposals?status=all、/meta、/voiceprints/<id>、/voiceprints 全 leaks []；无关旁人事件仍保留（未过度过滤）。合并 proposal 接受+删 target 后 events count 0、无泄漏；new_person 提案接受修正名后删除 events count 0、无泄漏。`recheck_voice.py`：pending proposal 删除后重接受 NotFoundError；声纹墓碑无 reason，custody 账本无删除 reason。**原始 events.jsonl 与 custody.jsonl 仍保留历史（见限制节）。** |
| H-2 | **旧 intro 泄漏与 Node 对齐已修复**；但 Python 消费方仍抑制合法正式名介绍（H-6）、地址部分更新清空另一字段（M-6） | `recheck_core.py`：DIRECT_ONLY_RESOLVED direct=小澈 / intro=None / relation=家人；REL_ONLY_RESOLVED direct=阿澈 / relation=朋友 / intro=None；Python render_owner_block 两场景均 OLD_INTRO_LEAK False。Node recheck_node.mjs 对手工 stale resolved（direct=小澈/relation=朋友/intro=这是阿澈，我的家人）输出无「介绍：」、NODE_STALE_NO_OLD_INTRO true，lib 与 src 输出相同。合法正式名快照：resolved 保留 intro=这是小明，我的朋友；Node NODE_LEGAL_INTRO_KEPT true；**Python prompt 结果见 H-6**；clear_intro 和 direct 同时提交时 CLEAR_INTRO_WITH_DIRECT 200 阿澈 None False 通过，但单独使用见 M-6。 |
| H-3 | **旧文本读时清洗已修复**；但多别名文本经 seed 解析器仍写成 confirmed direct（H-8） | `recheck_seed.py`：原始旧文本经 Python parse/sanitize 输出「小满是一个虚拟女孩。她要尊重在意的人的边界。」leaks [] idempotent True；variant1-5 清洗均无阿澈/爸爸/老爸/家人/主人残余（variant5 解析出的 direct 仍见 H-8）。standalone_webchat._self_persona() 与 _address_override()、code/webchat.persona_text() 对旧根均无泄漏；Node sanitizeSelfPersonaText、readPersonaCard/renderPersonaCard 对旧 identity.txt（含多别名变体）leaks false，NODE_OLD_PERSONA_LIB_MATCH true。**生产源码检索 爸爸|老爸：code/、setup/、dsh-plugin/lysmor-companion/src/ 0 命中；runtime 仅 social/resolve.py、social/maintenance.py、social/seed_defaults.py 的语义词表/清洗词表。** |
| H-4 | **已修复（升格合并/观察/模板/标签）；重复 confirm 的 custody 账本非严格幂等见 L-1** | `recheck_call.py`：异步两段后 flush_pending：N2_OUTCOME_ENROLL status=enrolled person_id=p_6a78... template=vt_9ad...，N2_OUTCOME_OBSERVATIONS [{'written':True,...}]；确认前 persons_active=2（owner+active 初识卡），confirm_speaker('B','p_owner',by='owner') 后 person_status=merged, merged_into=p_owner、persons_active=1，目标 current.recent.value=今天声音有点沙哑 writer=self layer=learned（旧观察投影到 target），旧卡 template_count 0，owner template_count=2，新模板 bind_status=confirmed，match(NEW)=confirmed p_owner；self/agent confirm 均 AuthorityError。store.events 与 snapshot revision 重复 confirm 不变（见 L-1：custody ledger 17→18 一行）。 |
| H-5 | **全局 notice 收紧已修复（旧 probe5/10 场景）**；call-derived per-person 同意在全局拒绝后的直接 custody.match 仍见 M-8 残留 | `recheck_voice.py`：record_consent(None, room_notice, enroll) 无 session→ValidationError；有 session 后 confirmed/owner_confirm→ConsentError、错 session→ConsentError、同 session 第二人→ConsentError、bind 到 confirm→ConsentError；self_initial 可行；consider_update 因 global 不授权 auto_update/not confirmed 被拒；全局 denied 后旧 global consent status=revoked, revoked=True，match 从 acquaintance 变 unknown，旧 consent 重用→ConsentError，无 ref 全局拒绝撤销全部旧 global；notice scope 为空→拒绝。`recheck_call.py`：两通不同 session 各自新 global consent（id 不同、各自建卡）；拒绝后的通话 effective_enabled=False、reason=consent_denied、无新人物/模板/观察写入；但直接 custody.match 旧模板仍 acquaintance（M-8）。 |
| M-1 | **match 信道隔离已修复**；consider_update(person_id) 拒绝原因误标留 L-2 | `recheck_voice.py`：phone 模板 match(channel='headset')→unknown person_id=None candidates=0，channel='phone'→confirmed p_a，channel=None→confirmed p_a。consider_update('p_a', channel='headset') 仍拒绝（见 L-2 原因码）。 |
| M-2 | **已修复** | `recheck_call.py`：cu.consider_update 注入 sleep(0.45) 后，process_utterance 返回 matched 阿澈、deferred.update={'status':'queued','accepted':None,'updated':False}，耗时 **0.016s**（<0.25s），worker calls_started=0；outcome_for('a1') 在 flush 前仍 queued；flush_pending 0.453s 后 outcome={'accepted':True,'updated':True,'template_id':'vt_new','previous_template_id':'vt_old'}，模板计数 total 2/active 1/superseded 1。 |
| M-3 | **claim/address 合并源锁已修复**；relation 锁仍在合并目标上被 preset 绕过（新增 M-7） | `recheck_core.py`：合并源 owner formal_name=源纠正名+address 源称呼/这是源纠正名，我的朋友 后，preset 写 target 的 formal_name、address 均 AuthorityError；同值 preset formal_name 幂等 skip（返回旧 seq=3）；`recheck_relmerge.py` 的 preset relation 仍被接受（M-7）。 |
| M-4 | **已修复** | `recheck_core.py`：display 旧名→新名后，display/formal_name/resolved.direct/intro 全为 新名/新名/新名/这是新名，我的朋友；locks 三项 value 同步新值；preset 写旧 formal_name/旧 address 均 AuthorityError；自定义 direct 阿旧+intro 含旧称的 p_y 改名新称后 direct 保持 阿旧、intro 更新为 这是新称，我的朋友，preset 写旧 intro 被拒。 |
| M-5 | **已修复** | `recheck_node.mjs`：快照含 closeness 0.87、relationship_metrics trust 0.91、recent 0.77 时输出「亲疏：很亲近（她的认识）；印象：很亲近（她的认识）」，NODE_NUMERIC_RAW_ABSENT true，无 0.87/0.91/0.77。 |

### 三、第二轮新发现清单（按严重度）

#### H-6（High，新增，阻塞验收）Python 消费方仍按旧 direct in intro 规则抑制合法正式名介绍；resolver/Node 保留但真实 Python 提示词丢弃

- **设计条款**：§4（姓名/直接称呼/介绍用语相互独立，主人确认优先；「怎么称呼、怎么介绍」各有独立字段）、§6（按确定度注入，消费方统一解析）、§9；H-2 本轮明确要求验证的合法正式名介绍。
- **位置**：`runtime/fish_runtime/lifekernel/mood_prompt_core.py:156-160`；`code/webchat/standalone_server.py:134-135`；`code/video/server.py:918-919`（三处均是 `if intro and intro_cert == 'confirmed' and (neutral or direct in intro)`）。对照：`runtime/fish_runtime/lifekernel/social/resolve.py:63-91,261-271` 已用当前有效名称集合（direct/display/aliases/confirmed formal_name）校验并返回合法 intro；`dsh-plugin/lysmor-companion/src/social.js:439-479` Node 已按 known-names-any 校验。
- **问题**：主人设置正式姓名 `小明`、直接称呼 `明明`、介绍 `这是小明，我的朋友`（关系 friend）时，`resolve_owner`/快照 `resolved` 正确保留 intro；但 Python `mood_prompt_core.render_owner_block` 以及 webchat/video 的旧 `direct in intro` 二次过滤发现 `明明` 不是 `这是小明，我的朋友` 的子串，便把主人已确认的介绍整句丢弃。结果：主导的 standalone_webchat Prompt、webchat Prompt、video Prompt 与 Node 人物段不一致；合法的正式名介绍只出现在 resolver/Node，实际 Python 对话看不到。第一轮 H-2 只修了 resolver/Node 的泄漏路径，遗漏了 Python 消费方。
- **真实复现证据**：`$py .out/social-review/recheck_seed.py`：
  - LEGAL_OWNER_RESOLVED {'direct': '明明', 'text': '明明', 'intro': '这是小明，我的朋友', 'intro_certainty': 'confirmed', 'relation': '朋友', ...}；LEGAL_OWNER_SNAPSHOT_HAS_INTRO True。
  - LEGAL_OWNER_MOOD_HAS_INTRO False、LEGAL_OWNER_STANDALONE_HAS_INTRO False、LEGAL_OWNER_WEBCHAT_HAS_INTRO False（三个 Python 真实渲染入口都丢弃）。
  - 同一快照 recheck_legal_owner_snapshot.json 交给 Node：NODE_HAS_INTRO true，输出行含「介绍：这是小明，我的朋友（确定）；称呼：明明（确定）；关系：朋友（确定）」。
  - code/video/server.py:918-919 与 mood_prompt_core/webchat 同构条件，已静态核对；本轮未直接 import video server（避免其重型依赖副作用），但三个消费方条件完全相同，mood_prompt_core/standalone/webchat 已动态复现。
- **最小修复**：删除三处 Python 消费方额外的 direct in intro 判断，直接信任 resolver 已经完成的名称/关系一致性校验（if intro and intro_certainty == 'confirmed': lines.append(...)），或抽一个 Python/Node 共用的 intro_is_usable 判定；补 direct != formal_name 的 Python prompt + webchat + video 回归，以及 stale intro 反例仍隐藏。
- **是否阻塞验收**：**是**（明确验收场景在真实 Python 提示词中未保留）。

#### H-7（High，新增，阻塞验收）B-2 旁路：旧通配 CORS 的 /api/prompt-fragment 仍允许任意网页跨源读取社交解析后的主人称呼/关系与私密情绪状态

- **设计条款**：§2（主人事实与权限边界由代码强制）、§6（社交事实仅按需进入提示词，不能成为无边界公开面）、§9；B-2 隐私/称呼边界。
- **位置**：`runtime/fish_runtime/lifekernel/standalone_webchat.py:2396-2401`（`_is_social_path` 只覆盖 /api/social* 与 /social*）、`:2483-2513`（非 social 响应仍 Access-Control-Allow-Origin: *；OPTIONS 也放行）、`:2568-2573`（GET 只在 social 路径调用 _social_guard）、`:2677-2696`（/api/prompt-fragment 返回 mood = build_prompt(STATE) 与 address = _address_override()）；`_bridge.gate` 默认回环免 token。
- **问题**：/api/social/* 已收紧，但第三方网页对 http://127.0.0.1:<port>/api/prompt-fragment?text=hello 发带 Origin: https://evil.example 的 GET 仍得到 200、ACAO:*，响应正文含社交账本解析出的已确认主人称呼、关系、介绍（以及 PAD/情绪等私密状态）。这不能写数据，也不泄漏整张人物网，但直接绕过 B-2「不能跨站读取社交事实」的边界，且 bridge.js 是 Node 服务端 fetch（不带 Origin），加同源/去通配限制不会影响插件。
- **真实复现证据**：`$py .out/social-review/recheck_http.py`（真实 server，临时根，owner 同源改成 同源成功称呼）：
  - EVIL_LEGACY_/api/prompt-fragment?text=hello status 200 err None ACAO * ...
  - ..._SOCIAL_LEAK True True；响应 JSON 正文前 240 字符已包含「你现在对用户的称呼是「同源成功称呼」」、「你和用户的关系已经确认：家人。」及「PAD：愉悦 +0.13 / 唤醒 0.66 / 掌控 +0.50；标签：安心、幸福、满足」。
  - 对照：同 Origin 的 GET /api/social/snapshot→403、GET /social→403；NO_BAD_MUTATION True。
- **最小修复**：把 /api/prompt-fragment（以及同类返回个人状态的 /api/screen、/api/push、/api/behavior、/api/proactive-status、/api/today-summary 等）纳入同一 Host/Origin/认证守卫，至少移除这些敏感端点的 ACAO:*；保留无 Origin 的本地 Node bridge 访问或改为经 token/自定义头访问；补恶意 Origin 的 prompt-fragment/状态端点回归，不要只按 /api/social 前缀划边界。
- **是否阻塞验收**：**是**（真实跨源读取社交已确认事实，B-2 未真正封口）。

#### H-8（High，新增，阻塞验收）多别名旧文本仍可被 seed 解析器当作 confirmed 直接称呼；H-3「不把爸爸当 direct」在长别名串上仍失守

- **设计条款**：§4（爸爸/老爸默认字面量根除；除非主人明确设定，否则不属于确定事实；模板/初始化清理）、§9；H-3 修复目标。
- **位置**：`runtime/fish_runtime/lifekernel/social/seed_defaults.py:125`（_PLAIN 未排除中文顿号 、）、`:188-196`（_looks_like_relation_or_address_word 只在 len(s) <= 8 时才调用 _relation_kind_from_value）、`:233-258`（_extract_direct_from_text 接受捕获的候选）、`:763,833`（_normalize_facts/_fresh_specs 把它写成 address direct）；上游真实入口：`runtime/fish_seed.py:139,223`、`configure.py:300,312`。
- **问题**：旧文本「平时她会叫阿澈老爸、老爹或者爸爸。」（中文顿号、总长 10）被 _extract_direct_from_text 捕获为 老爸、老爹或者爸爸；因长度 >8，_looks_like_relation_or_address_word 跳过关系词检查，_normalize_facts 把它当 inferred direct，由 seed_social_ledger 以 writer='preset' 写入 addr_seed_default confirmed address。随后 resolve_owner 把整串「老爸、老爹或者爸爸」当确定直接称呼进入真实提示词。旧文本清洗输出本身已干净（H-3 旧文本读时清洗有效），但 fresh seed/configure 把旧别名写进唯一事实源，比单纯读时泄漏更严重。
- **真实复现证据**：
  - `$py .out/social-review/recheck_seed_ledger.py`：SEED_APPLIED True FACTS_DIRECT \u8001\u7238\u3001\u8001\u7239\u6216\u8005\u7238\u7238，RESOLVED_DIRECT \u8001\u7238\u3001\u8001\u7239\u6216\u8005\u7238\u7238 LEAK_DAD True（即 老爸、老爹或者爸爸）。
  - `$py .out/social-review/recheck_seed.py` 的 variant5 解析结果 direct=老爸、老爹或者爸爸，而同一文本的清洗正文 PY_SANITIZE_variant5_RESULT leaks [] idempotent True——说明脏值发生在 parser/seed 路径而非清洗器。
  - `$py .out/social-review/recheck_seed2.py`：enum_alias（顿号）FACTS_DIRECT=老爸、老爹或者爸爸；plain_alias（或者连写）与 slash_alias（斜杠）FACTS_DIRECT=阿澈。直接调用 migrate_from_legacy 因硬编码 anchor 默认阿澈未泄漏，但 fresh seed 实际走 fish_seed.py → parse_seed_social_facts → seed_social_ledger(facts=...)，已由上面 recheck_seed_ledger.py 实证。
- **最小修复**：把地址/关系别名判定改为「候选整体或按 、／/,或者/或是/或/以及/还有 分割后的每段均为别名词」即拒绝，不再依赖 len<=8；或对文本推断 direct 的候选只要含任一地址/关系别名 token 即拒绝（显式 owner_address='爸爸' 按设计保留，不受影响）；_PLAIN 边界加入 、；在 seed_social_ledger、fish_seed.write_seed、configure.py 增加长别名串回归，断言 resolved/ledger address 不含旧别名串。
- **是否阻塞验收**：**是**（旧多别名可成为唯一事实源的 confirmed 直接称呼并进入 prompt，违反 §4/H-3）。

#### M-6（Medium，不单独阻塞但验收前应修）地址 direct/intro 被当作整条记录覆盖：仅更新 intro 或单独 clear_intro 会清空已确认的 direct

- **设计条款**：§3.1（姓名/关系/称呼/介绍独立字段）、§4（主人最新明确纠正；介绍用语独立字段）、§9；H-2 修复建议中的字段级语义。
- **位置**：`runtime/fish_runtime/lifekernel/social/resolve.py:185-208`（_pick_tier 每个字段都只取「最新一条 owner confirmed address」；该记录缺失 direct 时返回 None）、`:224-227`；`runtime/fish_runtime/lifekernel/social/http_api.py:1275-1304`（允许只传 clear_intro，错误提示也写明「清空介绍请使用 clear_intro 或 intro: null」）；`ledger.py:500-517` 原样写 direct=None。
- **问题**：owner 之前有 confirmed direct=阿澈 / intro=这是阿澈，我的朋友；随后 POST /api/social/address {addressee:'p_owner', clear_intro:true, layer:'confirmed'} 返回 200，但新地址记录 direct=None，resolver 认为最新 owner 记录同时覆盖两字段，于是 direct 变成 None、text='你'、neutral=True；同理，已有直接称呼 明明 的人只提交 intro 更新时，旧 明明 被清空成中性「对方」。这不是旧的 preset intro 回退，而是字段独立性丢失；UI 表单通常同时发送两个字段，所以主要影响按 API 文档部分更新的调用方/脚本。
- **真实复现证据**：`$py .out/social-review/recheck_core.py`：
  - CLEAR_INTRO_ALONE 200 None 你 None True、CLEAR_INTRO_ALONE_LOST_DIRECT True；
  - INTRO_ONLY_PERSON_AFTER_DIRECT 200 None 对方 这是小明，我的朋友、INTRO_ONLY_LOST_EXISTING_DIRECT True；
  - 对照同时传 direct 时：CLEAR_INTRO_WITH_DIRECT 200 阿澈 None False（正常）。
- **最小修复**：resolver 对 direct 与 intro 分别取「最近一条显式 touch 该字段（赋值或 clear）的 owner 记录」，缺失/未提供不覆盖另一字段；或 set_address 在 owner 只提供单字段时从上一 owner 记录保留另一字段（仅在显式 clear_direct/clear_intro 时清空）。补三组测试：direct-only→intro-only、clear_intro-only、clear_direct-only。
- **是否阻塞验收**：否（但属 H-2 字段独立性的新回归，建议本轮一并修）。

#### M-7（Medium，不单独阻塞）M-3 同类残漏：合并后 owner 在源人物的关系纠正锁没有按 effective 组合保护目标，preset 可写不同 relation kind

- **设计条款**：§2.3 纠正锁定、§5.3 合并保留纠正、§9「主人纠正不可被自动通道回滚」；与第一轮 M-3 同类。
- **位置**：`runtime/fish_runtime/lifekernel/social/authority.py:475-484`（preset 关系检查只匹配原始 from==frm and to==to 的 active owner relation，不沿 effective_id/合并组查找）；`resolve.py:230-257` 会把合并源的关系按 effective 端点投影并取最新 confirmed；snapshot.py 合并投影将 claims/relations 聚合到 target。
- **问题**：owner 确认 self→p_s 为 friend，将 p_s 合并到 p_t 后，解析结果应为朋友；preset 重跑向 target self→p_t 写 colleague（confirmed）时，因不存在原始 self→p_t owner relation，authority 放行，resolver 取最新关系变成同事，覆盖主人已确认的关系。claim/address 的 effective owner lock 已修复（M-3 验证通过），relation kind 仍未覆盖。
- **真实复现证据**：`$py .out/social-review/recheck_relmerge.py`：BEFORE 朋友；preset add_relation(from_id='self',to_id='p_t',kind='colleague',layer='confirmed',writer='preset') 返回 PRESET_EVENT 5 colleague；AFTER 同事。`recheck_core.py` 同名 preset_relation_target_BAD_ACCEPTED 7。
- **最小修复**：validate_relation_asserted 对 writer=='preset'/confirmed 检查时，把候选端点映射到 effective id，并收集 owner-confirmed active relations 的 effective 端点组；存在不同 kind 时 AuthorityError，同 kind 幂等 skip；合并时也可记录关系锁来源以便 split 还原。补「源关系 owner 纠正→合并→preset 写目标不同 kind」回归。
- **是否阻塞验收**：否（preset 为初始化通道；但同一锁原则未闭环，建议修）。

#### M-8（Medium，不单独阻塞）H-5 残留：全局拒绝不撤销通话派生的 per-person room_notice 同意；直接 custody.match 仍把旧模板判为 acquaintance

- **设计条款**：§7.1（参与者可拒绝；拒绝者不建声纹模板）、§7.3、§9；H-5「全局拒绝撤销旧同意」。
- **位置**：`runtime/fish_runtime/lifekernel/social/voiceprints.py:1469-1492`（全局 person_id=None 的 negative 只遍历并撤销 person_id is None 的正向记录，跳过 per-person consent）、`:1213-1222`（默认 per-person 选择只看该人自己的 consents）；`social/call_voice_session.py:1131-1136` 为每个新初识人物写一条 person_id=pid, method='room_notice', scope=('enroll',) 的 per-person no_objection 同意。
- **问题**：CallVoiceSession 正常建档后，custody.status(pid) 的授权来自 per-person room_notice consent。owner 随后用 record_consent(None, status='denied', method='room_notice', notice_ref=同一 notice) 记录全局拒绝，旧 global consent 被撤销，但 per-person 同意仍 no_objection/revoked=False，status(pid) consent_status='granted'，custody.match(新向量) 仍返回 acquaintance pid。活跃的 CallVoiceSession 自身在 process_utterance 步骤 4b（call_voice_session.py:1818-1831）会因 _globally_denied() 提前返回 consent_denied，所以**当前通话路径不会使用该旧模板**；但直接 custody 匹配、HTTP 声纹状态与账本授权仍与全局拒绝矛盾，属于本轮「全局拒绝撤销旧同意」未覆盖的派生同意。
- **真实复现证据**：`$py .out/social-review/recheck_call.py`：
  - AFTER_GLOBAL_DENY_STATUS_PID1 granted [('room_notice', 'no_objection', False, 'call-sess-1')]
  - AFTER_GLOBAL_DENY_DIRECT_MATCH_OLD_TEMPLATE acquaintance p_36d421ae73a4 acquaintance_threshold_and_margin_met（当次生成的 p_...）。
  - 对照同一脚本：DENIED_CALL_IMMEDIATE consent_denied unknown 另一位声音 consent_denied {}、effective_enabled False；recheck_voice.py 旧 global consent 重用已全部 ConsentError（H-5 原问题已修）。
- **最小修复**：记录全局拒绝（带 notice_ref/session_id）时，同时撤销/阻断同 notice/session 派生的 per-person notice 同意（或在 _consent_authorizes/_select_consent 中对 method in _NOTICE_METHODS 的 per-person 同意检查匹配的 global negative 并视为无效），让 status 报 denied、match 排除旧模板；补「通话建档→全局拒绝→status/match/新通话」测试。
- **是否阻塞验收**：否（活跃通话入口已拦截，但直接 custody 面仍可通过；建议修以闭合 §7.1）。

#### L-1（Low，不单独阻塞）H-4 残留：第二次 confirm_speaker 追加一条 template.bound 把模板 consent_id 换成搬移后的 room_notice 同意；custody 账本非严格幂等

- **设计条款/验收要求**：H-4 复测要求「repeat confirm 幂等」；§7.5 可回溯、最小副作用。
- **位置**：`runtime/fish_runtime/lifekernel/social/call_voice_session.py:2481-2484`（_ensure_person_enroll_consent 选最新 active enroll 同意）、`:2512-2533`（每次 confirm 对所有 tids 调 custody.bind(..., consent_id=target_consent_id)）、`:806-860`（合并搬移后的 room_notice 同意比原 owner explicit_in_call 同意更晚，被选中）；`voiceprints.py:2229-2242`（仅当 rec.consent_id == consent['id'] 才 noop，否则 template.bound 追加）。
- **真实复现证据**：`recheck_call.py`：store events 与 snapshot revision 重复 confirm 前后均 7（ev_before==ev_after、rev_before==rev_after 为 True），模板数不变；但 REPEAT_CONFIRM_IDEMPOTENT True True True False ... vp_lines 17 18；REPEAT_CONFIRM_NEW_VP_KINDS [('template.bound', 'vt_...', 'p_owner', 'vc_f4b...')]；第三次 confirm THIRD_CONFIRM_VP_LINES 17 18 18 third_added 0，说明第二次多写一行后收敛；状态、模板、匹配均未破坏。
- **最小修复**：confirm_speaker 若模板已 active/confirmed/person_id==target 且其现有 consent 仍对 enroll 有效，则复用现有 consent_id（或直接跳过 bind）；或在 _ensure_person_enroll_consent 优先复用已绑定模板的同意而非盲选最新。补断言第二次 confirm 后 custody ledger 行数不变。
- **是否阻塞验收**：否。

#### L-2（Low，不单独阻塞）M-1 残漏：按 person_id 调 consider_update 且 channel 不匹配时，拒绝原因误报 target_not_active

- **设计条款**：§7.2/§7.3（不同信道不混用、不合格样本拒绝并给出可理解原因）。
- **位置**：`runtime/fish_runtime/lifekernel/social/voiceprints.py:2013-2031`：先按 req_channel 过滤 active templates；过滤后为空进入 if existing: return _reject_update(..., 'target_not_active')，但人物和模板实际都是 active，只是信道不兼容。
- **真实复现证据**：`$py .out/social-review/recheck_voice.py`：UPDATE_CHANNEL_MISMATCH False target_not_active（查询 phone 模板用 headset 调 consider_update('p_a', ...)）。拒绝本身安全，仅原因码/诊断错误，可能误导调用方以为是人物归档。
- **最小修复**：在 channel/model 过滤前保留 active target 集合，过滤后为空时区分 channel_mismatch/model_mismatch/target_not_active；或用模板 id 时已有正确 channel_mismatch 分支统一返回。
- **是否阻塞验收**：否。

### 四、已验证无问题/已修复的关键点（补充证据）

- **账本与投影**：并发 4 进程各 15 条（含迁移共 65 事件）seq_ok True unique_ids True、snapshot revision 65、rebuild 字节一致；损坏行 events() 抛 ValidationError、resolver 中性降级；快照手改/缺失自愈与测试 test_tampered_or_missing_snapshot_is_rebuilt_from_ledger 仍通过（实跑全量 193 项含此测试）。
- **权限**：recheck_core.py HTTP body 传 writer/by/actor 均 403；self/preset/agent 调 decide_proposal 均 AuthorityError；owner 接受 corrected_value=主人改的 后 current 与 lock 均更新，preset 回写旧名 AuthorityError；self 相反证据只在 proposals pending，不入 current。
- **迁移/打包**：probe9b.py 确认 zip 只含 events.jsonl + snapshot.json 与人格文件，无 voiceprints；导入目标 has_social_events True, voices_dir_exists False。fish_migrate.commit_migration 保留目标已有账本、不覆盖（既有 config integration 测试通过）；本轮未发现新回滚。
- **旧文本/提示词**：Node recheck_node.mjs 对旧身份文本输出「小满是一个虚拟女孩。她要尊重在意的人的边界。」无 阿澈/爸爸/老爸/家人/主人；NODE_NO_SNAP {"ok":false,"reason":"missing","text":"","included":[]}、NODE_BAD_SCHEMA unsupported_schema_version、NODE_CORRUPT_SHAPE invalid_snapshot:persons 均中性降级不抛错；talkPersona 稳定段无爸爸/老爸。
- **声纹基本安全**：recheck_voice.py 删除后墓碑 biometric=False、templates/consents 清空、无 .npy、match unknown；未撤销 global consent 不可用于确认/auto_update/第二人/其他 session；notice scope 无 enroll 被拒。recheck_vpraw.py：删除后 status(pid) 与 status() 不含 隐私标签甲/隐私证据乙/隐私引子丙，.npy 列表为空。

### 五、仍然存在的限制与未落地项（如实区分）

1. **原始审计账本的 PII 留存（设计允许不可变审计但需隐私政策界定）**：recheck_core.py 显示删除后 HTTP 读 API 已全部脱敏，但 state/social/events.jsonl 仍有 17 行原始历史（含被删者姓名/备注/证据/reason）；recheck_vpraw.py 显示 state/social/voiceprints/custody.jsonl 仍保留 subject_label='隐私标签甲'、evidence 中的 隐私证据乙、template.enrolled.evidence_ref='隐私引子丙'（删除 reason 不写入 custody 账本）；status/HTTP 不返回这些、向量 .npy 已删。若磁盘/备份本身属于隐私威胁模型，需在后续设计契约明确「审计最小化/加密封存/保留期限」，当前实现只保证读 API 不回放。
2. **通话声纹仍为未接线库能力**：runtime/fish_runtime/lifekernel/social/call_voice_session.py 仅在测试/本复审探针被 import；code/video/server.py、插件通话分支、真实 standalone 通话路径未实例化它；无真实 VAD/ASR/声纹 embedding 提取、TTS 排除、回放/合成检测；默认 enabled=False 是构造参数，无持久 settings 开关；全部验证用合成向量。CallVoiceSession 已实现异步 worker/flush，但接入真实通话时仍需保证调用方按协议关闭/收尾并配置可信阈值。
3. **真实阈值校准未完成**：无生产 calibration.json 和真实同意采集的分信道校准数据；match 无校准输出 uncalibrated，consider_update 无校准 fail-closed，自动学习只能依赖测试/显式 thresholds 或合成校准。设计 §7 要求真实授权数据校准后再开启自动学习，属后续阶段。
4. **人物志声纹 UI/HTTP 入口不完整**：HTTP 只有 consent/revoke/unbind/delete/rollback/sync；无 enroll、match/试认、bind、reject、calibrate、consider_update 的 HTTP/UI 入口（http_api.py:1539-1542、standalone_static/social.js）；合并后拆分隔离的模板目前仍可通过库 bind 重新确认，但 UI 无法完成此操作。另 HTTP _post_voice 的 consent 未转发 session_id/call_id（http_api.py:1459-1462），而新 record_consent 对全局 room notice 要求 session_id，因此 UI/HTTP 只能记录 per-person 同意，不能通过人物志创建全局 notice 同意。
5. **自主维护抽取仍未接真实数据源**：maintenance.py 的 extract_proposals/record_self_meeting/update_impression 仅测试直接调用；code/tools/nightly_brain.py:127-143 仍只调用无 items 的 run_maintenance()（实际运行 suggest_merges + decay），不读 livingmemory.db/对话候选；record_self_meeting 无生产生活事件调用。§5.1/§5.2 的自动抽取目前仍是库能力而非已接线行为。
6. **淡忘/沉睡与关系网深化**：decay_and_stale 只把过期 learned soft 标 stale；无 sleeping 状态持久投影、无主动提起频率自动降低；归档/恢复仍 owner 手动；第三方关系推理/脑图写回仍属阶段 5 未落地。
7. **旧 relationship.json 兼容仍在**：initiative_engine.py:137-184 在无 social 快照/无 events 时只读回退旧文件；runtime/fish_seed.py:184-243 写入 source: social_projection 兼容投影，且 write_seed 重跑仍会备份重写 persona/life 文件（虽 social ledger 不覆盖且 seed_social_ledger 跳过已存在账本）；旧文件仍在磁盘，未彻底退役。fish_migrate.MIGRATION_FILES 不迁移 voiceprints/，迁移数据根后声纹不会跟随（隐私默认合理，但需产品文档明确）。
8. **Node 只读快照不校验 digest**：dsh-plugin/lysmor-companion/src/social.js 只校验基本 schema/mtime/size 缓存，不校验 digest 与 ledger 一致性；手改合法 JSON 在 Python 下次读取前可被 Node 消费（残余风险，契约只要求损坏/旧 schema 中性降级）。
9. **测试盲区（本轮新增 High/Medium 未被现有测试覆盖）**：
   - 现有 Python prompt 测试没有 direct=明明, formal_name=小明, intro=这是小明，我的朋友；Node 测试覆盖了 known-names-any，Python 消费方三处仍保留旧条件。
   - test_social_http_security.py 只测 /api/social* 与 /social*，没有恶意 Origin 测 /api/prompt-fragment 等保留通配 CORS 的状态端点。
   - test_social_seed.py 旧多别名用例使用逗号/句号（爸爸，或者老爸），未覆盖中文顿号长串「老爸、老爹或者爸爸」经 seed_social_ledger 写入 direct。
   - test_address_explicit_clear_intro_and_direct 只测同时给 direct；未测 clear_intro 单独或 intro-only 更新是否保留 direct。
   - relation lock merge 测试未组合「owner 确认关系→合并→preset 写目标不同 kind」；test_social_call_voice_session.py:657,1122 的 repeat confirm 只断言 store events 不增，未断言 custody ledger 行数/consent 绑定不变；全局拒绝测试只针对 global consent，未测通话派生 per-person room_notice consent。

### 六、第二轮探针文件（均在 .out/social-review/，不写真实 data/）

recheck_voice.py、recheck_core.py、recheck_http.py、recheck_call.py、recheck_seed.py、recheck_seed2.py、recheck_seed_ledger.py、recheck_relmerge.py、recheck_vpraw.py、recheck_node.mjs、recheck_libsync.mjs，以及本轮复用回归的旧 probe9.py（前段）与 probe9b.py。

---

## 第一轮历史结论与发现（保留）

以下为第二轮修复前的原始评审记录，文中“当前/未修复”均指第一轮时点；第二轮状态见“复审（第二轮）”，最终状态见文末“复审（第三轮/最终）”。



---

## 复审（第三轮/最终，2026-12-18）

- 复审角色：`design-reviewer`（非作者；本轮仍未修改任何生产代码或测试文件，未执行 git checkout/reset/clean/commit，未安装依赖、未联网；只修改本报告并在 `.out/social-review/` 下新增/运行独立探针，所有写入均在 tempfile/临时目录，不触碰真实 `data/`）。
- 复审范围：上一轮 H-6/H-7/H-8（High）与 M-6/M-7/M-8（Medium）、L-1/L-2（Low）；同时回归复跑第一/二轮主要修复。
- 复审方法：不依赖实现代理自述与新增测试通过；阅读修复处关键代码，独立编写 `recheck_final_*` 探针并在临时目录真实复现；最后再跑全量测试。
- **最终结论：通过（附已知限制/残余风险）。** 上一轮全部 3 项 High、3 项 Medium、2 项 Low 均确认修复；本轮未发现新的 blocker/high/medium，仅记录 1 项非阻断 Low（L-3，owner 确认的关系同义措辞 intro 被两端保守抑制）。

### 一、最终测试与探针（实跑命令与输出摘要）

1. 修复聚焦测试：`$py -m unittest tests.test_social_voiceprints tests.test_social_call_voice_session tests.test_social_ledger tests.test_social_authority tests.test_social_resolver tests.test_social_http_api tests.test_social_http_security tests.test_social_prompt_runtime tests.test_social_seed tests.test_social_config_integration tests.test_social_maintenance` → **Ran 167 tests in 17.547s — OK**（exit 0）。
2. 全量社交测试：`$py -m unittest discover -s tests -p 'test_social_*.py'` → **Ran 210 tests in 24.493s — OK**（exit 0）。
3. Node 社交/人格相关：`node --test dsh-plugin/lysmor-companion/tests/social-*.test.mjs dsh-plugin/lysmor-companion/tests/section.test.mjs dsh-plugin/lysmor-companion/tests/context-assembler.test.mjs dsh-plugin/lysmor-companion/tests/context-wiring.test.mjs` → **tests 108 / pass 108 / fail 0**；追加 `branch-protocol.test.mjs config.test.mjs config-v4.test.mjs talk-lane.test.mjs turn-gate.test.mjs turn-vis.test.mjs` → **tests 160 / pass 160 / fail 0**。
4. `node .out/social-review/recheck_libsync.mjs` → **SRC_FILES 49 DIFFS []**（插件 `src` 与 `lib` 同步）。
5. 第三轮独立探针（均在临时 root，不写真实 `data/`）：
   - `$py .out/social-review/recheck_final_core.py`：H-6 三类 Python 消费方 + 冲突抑制；M-6 字段独立性；M-7 合并/proposal 合并/拆分的关系纠正锁。退出码 0。
   - `$py .out/social-review/recheck_final_seed.py`：H-8 15 种多别名旧文本（顿号/逗号/空格/斜杠/或者/还有/以及/和/跟/或/管…叫/称呼是…）；真实 `seed_social_ledger`、`fish_seed.write_seed`、`configure.save_identity` 与显式 `owner_address='爸爸'`。退出码 0。
   - `$py .out/social-review/recheck_final_voice.py`：B-1 回归（提案 merge/split/cascade delete 无手动 sync）与 M-8/H-5/L-2。退出码 0。
   - `$py .out/social-review/recheck_final_call.py`：H-4/L-1/M-2/M-8 通话适配（flush_pending 新异步契约 + 新 consent API）。退出码 0。
   - `$py .out/social-review/recheck_final_http.py`：真实 ThreadingHTTPServer、随机端口，恶意 Origin GET/OPTIONS/POST `/api/prompt-fragment`、坏 Host、无 Origin 回环、同源成功；social API 恶意/缺头/坏头/同源成功。退出码 0。
   - `node .out/social-review/recheck_final_node.mjs`：真实修复后 legal/conflict 快照、Node stale 防御、旧身份/人格卡清洗、talkPersona、数字定性化、缺失/坏/旧 schema 降级；`src`/`lib` 结果一致。退出码 0。
   - 前两轮探针回归复跑：`recheck_voice.py`、`recheck_core.py`、`recheck_http.py`、`recheck_call.py`、`recheck_seed.py`、`recheck_seed2.py`、`recheck_seed_ledger.py`、`recheck_node.mjs` 均退出 0（`recheck_relmerge.py` 本轮按预期在 preset 覆盖被 AuthorityError 拦截处抛出，由 `recheck_final_core.py` 的 M-7 场景完整断言取代）。

### 二、上一轮发现逐条复核（状态、位置、独立证据）

| 编号 | 最终状态 | 关键位置 | 独立复跑输出摘要 |
|---|---|---|---|
| H-6（High） | **已修复** | `mood_prompt_core.py:156-163`、`code/webchat/standalone_server.py:134-137`、`code/video/server.py:924-927`（移除消费方 `direct in intro` 二次过滤，信任 resolver）；`social/resolve.py:63-111,270-280`；`dsh-plugin/lysmor-companion/src/social.js:463-476,539-540`（Node 对齐） | `recheck_final_core.py`：`LEGAL_RESOLVED 明明 这是小明，我的朋友 朋友 confirmed`；`PY_MOOD_HAS_LEGAL_INTRO True HAS_DIRECT True`；`WEBCHAT_HAS_LEGAL_INTRO True`；`STANDALONE_HAS_LEGAL_INTRO True`；`VIDEO_HAS_LEGAL_INTRO True VIDEO_BASE_HAS_LEGAL True`；冲突后 `CONFLICT_RELATION 家人 None none`、`CONFLICT_INTRO_SUPPRESSED True`。`recheck_final_node.mjs`：`NODE_H6_LEGAL_KEPT true true`、`NODE_H6_CONFLICT_SUPPRESSED true`、`NODE_H6_STALE_FILTERED true`、`NODE_H6_TALK_NO_DAD true HAS_LEGAL_OR_DIRECT true`；`src`/`lib` 一致。 |
| H-7（High） | **已修复** | `standalone_webchat.py:2396-2405`（`/api/prompt-fragment` 纳入 `_is_social_path`）、`:2441-2485`（Host/Origin/owner 头守卫）、`:2526-2555`（敏感路径无 ACAO、OPTIONS 不授权）、`:2615-2620,2760-2763`（GET/POST 前置守卫）；`standalone_static/social.js:250-256` 写请求带 `X-Lysmor-Owner: 1` | `recheck_final_http.py`（真实 HTTP）：`H7_EVIL_GET_PROMPT 403 forbidden_origin ACAO None`、`H7_EVIL_OPTIONS_PROMPT 403 ... ACAO None`、`H7_EVIL_POST_PROMPT 403 ... ACAO None`、`H7_EVIL_HOST_PROMPT 403 forbidden_host`，四者正文均无 `同源成功称呼/称呼与关系/PAD`；`H7_LOOPBACK_NO_ORIGIN_PROMPT 200 ... ACAO None`（含 address/PAD 正常状态）；`H7_SAME_ORIGIN_PROMPT 200 ... ACAO None`。旧 `recheck_http.py` 复跑：恶意 OPTIONS/GET/POST 各 15 轮均 403 无 ACAO，恶意 POST 15 轮无连接错误。 |
| H-8（High） | **已修复** | `social/seed_defaults.py:95-111`（别名词表/全串正则）、`:128-133`（顿号/斜杠等边界）、`:147-173`（候选截断与任一别名 token 拒绝）、`:226-234`（不再按长度跳过关系/别名检查）、`:271-298`（抽取链）；`standalone_webchat.py:310-324` 读时清洗；`dsh-plugin/lysmor-companion/src/persona.js:69-141` 自包含清洗 | `recheck_final_seed.py`：15 个变体全部 `ok True direct \u963f\u6f88`、清洗正文无 `爸爸/老爸/老爹/主人/、/或者//`、幂等；`SEED_VARIANTS_ALL_OK True count 15`；`EXPLICIT_OWNER_ADDRESS_RESPECTED 爸爸 True`；真实入口 `LEDGER_ACTUAL True 阿澈 这是阿澈，我的家人 leaks []`、`FISH_SEED_ACTUAL True social_applied True direct 阿澈 identity_leaks [] direct_leaks []`、`CONFIGURE_ACTUAL exists True direct 阿澈 leaks []`、`CONFIGURE_EXPLICIT_KINSHIP 爸爸 True identity_has_dad False`。`recheck_final_node.mjs`：`NODE_H3_SANITIZE_old/v5 leaks false`、`NODE_H3_PERSONA_CLEAN true LIB_SAME true`。 |
| M-6（Medium） | **已修复** | `social/ledger.py:500-565`（`set_address` 在 owner/preset confirmed 局部更新时继承当前有效 direct；显式 clear_direct 才清空）；`social/resolve.py:185-217`（direct/intro 字段级独立；intro 省略不复活）；`social/http_api.py:1260-1305` | `recheck_final_core.py`: `INTRO_ONLY 200 明明 明明 这是小明，我的朋友 confirmed relation 朋友`、`INTRO_ONLY_DIRECT_KEPT True`、`INTRO_ONLY_LOCK_ADDR 明明`；`INTRO_B_DIRECT_KEPT True`；`CLEAR_INTRO_ALONE 200 明明 明明 None False`、`CLEAR_INTRO_KEEPS_DIRECT True CLEAR_INTRO_LOCK_NONE True`；`DIRECT_ONLY_AFTER_INTRO 200 小明明 None none`、`DIRECT_ONLY_NO_INTRO_REVIVE True`；`CLEAR_DIRECT_AND_INTRO None 对方 True None`。 |
| M-7（Medium） | **已修复** | `social/authority.py:464-501`（preset confirmed relation 对 active merge group 的 effective 端点检查 owner confirmed relation；不同 kind 拒绝、同 kind 幂等 skip；split 后按当前组还原） | `recheck_final_core.py`: 手工 merge 后 `M7_TARGET_PRESET_DIFF_REJECTED AuthorityError`、`M7_LEDGER_SNAPSHOT_UNCHANGED True`、`M7_SAME_KIND_SKIP True True`；拆分后 `M7_AFTER_SPLIT_SRC_REL 朋友 TARGET_REL None`、`M7_SPLIT_SRC_PRESET_REJECTED`、`M7_SPLIT_TARGET_UNLOCKED 同事`；proposal merge 同路径：`M7_PROPOSAL_TARGET_PRESET_REJECTED`、owner 可改 `M7_OWNER_CORRECT_TARGET 家人`、旧 kind `M7_STALE_AFTER_OWNER_REJECTED friend/colleague`、拆分后 `M7_PROPOSAL_AFTER_SPLIT 朋友 家人` 且两侧 preset 旧 kind 均拒绝。 |
| M-8（Medium） | **已修复** | `social/voiceprints.py:1134-1209`（全局拒绝阻断全局 consent 复用）、`:1469-1505`（全局 denied/refused/opted_out/withdrawn 撤销匹配 notice_ref/session 的全局同意与通话派生 per-person notice-method 同意，不撤 explicit owner person 级授权）；`call_voice_session.py` 适配新 API | `recheck_final_voice.py`：`denied/refused/opted_out/withdrawn` 四状态均 `before confirmed granted` → `after unknown None revoked all_revoked True auto_allowed False update False False no_auto_update_consent tpl_lifecycle active tpl_version 1`；`M8_REAUTHORIZE ... confirmed confirmed p_notice_i auto_allowed True`；无 ref/session 的全局拒绝后 `explicit granted confirmed p_owner_explicit auto True`，而 `notice_other revoked unknown None`。`recheck_final_call.py`：通话派生通知同意从 `active granted` → 全局拒绝后 `revoked all_revoked True auto_allowed False match unknown None update False binding_not_confirmed`；新会话 `consent_denied`、`no_store_events True no_vp_bytes True no_new_active_person True`；owner 重新 explicit 授权 + bind 后 `confirmed granted True confirmed p_... True`。 |
| L-1（Low） | **已修复** | `call_voice_session.py:901-960`（已确认判断含有效 consent）、`:2547-2588`（幂等响应零写）、`:2590-2622`（重复确认提前返回）；`voiceprints.py:2247-2265`（同绑定幂等） | `recheck_final_call.py`：第 2、3 次 `confirm_speaker` 均 `ok True idempotent True already True same_store_events True same_snapshot_bytes True same_vp_ledger_bytes True tpl_same True consent_id_same True warnings [] errors []`；首次合并后 `old merged p_owner active 1 old_tpls 0 target_tpls 2`，观察迁移 `今天声音有点沙哑 learned True`，模板匹配 `p_owner confirmed`。`self`/`agent` 调用仍 `AuthorityError`。 |
| L-2（Low） | **已修复** | `social/voiceprints.py:2013-2064`（先保留 active 集合，再按 model/channel 过滤并区分 `model_mismatch`/`channel_mismatch`/`target_not_active`）、`:2088-2096`（模板 id 路径同步修正） | `recheck_final_voice.py`：`L2_PERSON_CHANNEL_MISMATCH False False channel_mismatch tpl_unchanged True npy_unchanged True version 1 channel phone`；`L2_TEMPLATE_CHANNEL_MISMATCH False False channel_mismatch`；正向 `L2_POSITIVE_CONTROL True True 2 phone`；全量 `test_consider_update_person_id_reports_channel_mismatch_and_keeps_template` 通过。 |

#### L-3（Low，不阻塞验收；第三轮新发现）owner 确认的关系同义词 intro 被保守误抑制

- **设计条款**：§3.3/§4（intro 为独立 owner 确认字段；H-2 要求 intro 名称有效且与当前关系一致）。
- **位置**：`runtime/fish_runtime/lifekernel/social/resolve.py:77-85`（confirmed relation 必须包含 canonical 中文标签如「朋友」「家人」）；`dsh-plugin/lysmor-companion/src/social.js:469-475` 同样 `intro.includes(relation)`。
- **问题**：owner confirmed `formal_name=小明`、`direct=明明`、`relation=friend`、`intro=这是小明，我的好友` 时，「好友」与朋友关系一致，但 resolver 因「朋友」不在 intro 而丢弃，Node 同样抑制；属保守误抑制（合法介绍不展示），不是隐私泄漏或越权。
- **真实复现证据**（独立一次性临时目录探针，Python 临时 root + Node 手写等价快照）：`PY_SYNONYM_INTRO None none 朋友`；`NODE_SYNONYM_INTRO ... 称呼：明明（确定）；关系：朋友（确定）`（渲染文本不含 intro/介绍）。
- **建议最小修复**：关系一致性判断同时接受当前 relation kind 的同义词（Python `RELATION_WORDS` 已列「好友/挚友」等，Node `RELATION_TERMS` 可补同义词或复用 kind 词表）；不改变「旧名/冲突关系隐藏」的否定用例。
- **是否阻塞验收**：否。常规 canonical 标签（这是小明，我的朋友/这是阿澈，我的家人）两端均保留且冲突均抑制；本项为低风险可用性残漏，可在后续迭代处理。

### 三、此前修复项回归复核（保持有效）

- **B-1 声纹生命周期**：`recheck_final_voice.py`：提案 merge 接受后无需手动 sync：`B1_MERGE_NO_SYNC_MATCH confirmed p_tgt template_is_source True`；`B1_TARGET_MATCH_IS_TARGET p_tgt`；重复 sync `processed 0 reconciled []` 且 custody 账本字节不变；split 用 decision event id 后源模板 `quarantined`、`split_pending_owner True`、源向量 `unknown`，目标自身向量仍 `confirmed p_tgt`，owner rebind 源后恢复 `confirmed p_src`；级联删除后 `statuses {'p_s2': 'deleted', 'p_t2': 'deleted'} npys [] match unknown None`、墓碑计数归零、无自由文本 reason、重复 sync 无重复动作。旧 `recheck_voice.py` 同样输出 `AFTER_ACCEPT_NO_MANUAL_SYNC_MATCH confirmed p_tgt True`、`CASCADE_DELETE_NO_MANUAL_SYNC ... npys [] match unknown`、`CORRECTED_TARGET_MERGE confirmed p_t2`。
- **B-2/H-7 真实 HTTP 边界**：`recheck_final_http.py`：`B2_EVIL_OPTIONS_SOCIAL/B2_EVIL_GET_SNAPSHOT/B2_EVIL_POST_WITH_HEADER` 均 403 且 `ACAO None`；同源 POST 缺 owner 头/值为 0 均 403 `owner_header_required`；`B2_SAME_ORIGIN_GOOD_POST 200` 且状态变为 `最终确认称呼`；`B2_NO_BAD_MUTATION True`；`B2_EVIL_STATIC_SOCIAL 403`，`B2_LOCAL_STATIC_SOCIAL 200`。旧 `recheck_http.py` 同源成功且 15 轮恶意 POST 均 403 无 ACAO。
- **H-1 隐私删除读面**：`recheck_core.py` 的 `PRIV_GET` 九类读面（events 全量/since/目标过滤、人物详情/列表、提案、meta、声纹详情/总览）全部 `leaks []`；级联删除后 `MERGE_CASCADE_EVENTS 200 0 leaks []`；新人物隐私删除 `NEW_PERSON_PRIV_EVENTS 200 0 leaks []`；`SNAP_TOMBSTONE` 仅 `id/status/deleted_at/merged_into`；`recheck_final_voice.py` 墓碑/状态无删除 reason，`.npy` 为空。原始 `events.jsonl`/`custody.jsonl` 仍保留不可变历史（下节限制），读 API 不回放。
- **H-2/H-3/H-4/H-5/M-1…M-5**：`recheck_seed.py` 旧身份在 standalone/webchat 与 Node 均无 `阿澈/爸爸/老爸/家人/主人` 残留，合法正式名介绍三类 Python 消费方保留；`recheck_call.py` 复跑确认 H-4 合并旧初识卡、观察迁移、模板迁 target、`REPEAT_CONFIRM_IDEMPOTENT True True True True`；H-5 全局同意无 session 被拒、跨 session 不同全局 consent、跨人物复用被拒、核心撤销后不可复用；M-2 `SLOW_CONSIDER_LATENCY_SECONDS 0.015 <0.25`、flush 后 `update accepted True updated True`；M-1 跨信道 match `unknown`。`recheck_core.py` 复跑 M-3/M-4：preset 覆盖 owner lock 拒绝、改名同步 formal_name/address/intro 与三把锁、带 writer/by/actor 伪造 HTTP 均 403、self/preset/agent decide 均 AuthorityError、owner corrected_value 生效并锁住 preset 回滚。
- **Node 降级与 M-5**：`recheck_final_node.mjs`: `NODE_H6_LEGAL_KEPT true true`、`NODE_H6_CONFLICT_SUPPRESSED true`、`NODE_M5_RAW_ABSENT true HAS_QUAL true`、`NODE_DEGRADE` 对 missing/unsupported_schema_version/invalid_snapshot:persons 返回 `ok:false` 不抛错；`src`/`lib` 输出一致。

### 四、最终结论与设计核心条款

- **通过（附已知限制/残余风险）**：§2 四类写入者/权限矩阵/owner 纠正锁与合并组有效锁、§3 唯一事实源/追加账本/确定性投影/人物-关系-称呼分离/声纹独立保管、§4 默认称呼字面量根除与确定性优先级、§5 提案/纠错/合并拆分/淡忘边界、§6 按需注入/确定性措辞/人物志只读投影、§7 声纹同意边界/默认关闭/开放集拒识与生命周期/不留音频/不单独认证、§8/§9 验收核心要求在已接线的库与 HTTP/Node 路径上满足；第三轮未发现新的 blocker/high/medium。
- 除上述 1 项非阻断 Low（L-3）外，本轮没有未关闭的 blocker/high/medium 发现项；下列均为**已知限制/后续阶段或残余风险**，不构成本轮阻断。

### 五、仍然存在的限制与未落地项（如实区分核心/后续阶段/残余风险）

1. **原始不可变审计账本仍保留历史 PII**：`state/social/events.jsonl` 与 `state/social/voiceprints/custody.jsonl` 保留历史事件（`recheck_core.py` 旧探针 `RAW_LEDGER_STILL_CONTAINS_HISTORY True`）；读 API、快照、人物志、提案、墓碑、声纹状态不回放被删者姓名/reason/证据，向量 `.npy` 已删除。若磁盘/备份属于隐私威胁模型，后续需定义审计最小化/加密/留存期限；当前满足“读 API 不泄漏、不可变审计允许保留”的设计边界。
2. **真实通话音频管线未接线**：`CallVoiceSession` 仍是库能力（测试/独立探针实例化），真实通话/VAD/ASR/声纹 embedding 提取管线未接入；全部验证使用合成向量；构造默认 `enabled=False`，但还没有持久化设置开关或真实通话入口；不存音频由库契约和测试保证。
3. **真实声纹校准数据未就绪**：仓库无生产 `calibration.json` 与真实授权采集的分信道校准；未校准时 `match` 返回 `uncalibrated`（不确认），`consider_update` fail-closed 拒绝自动学习。自动学习只能在显式测试阈值/后续真实授权校准后开启，属设计后续阶段。
4. **人物志声纹 UI/HTTP 入口不完整**：HTTP 仅暴露 consent/revoke/unbind/delete/rollback/sync；无人格志 enroll/试认 match/bind/reject/calibrate/consider_update 的 UI/HTTP 入口。且 `http_api.py:1459-1462` 的 `/voiceprints/consent` 仍未转发 `session_id`/`call_id`，在收紧后的 consent API 下无法经该 HTTP 路由创建全局 `room_notice` 同意（per-person explicit 同意正常）；全局通话通知同意由通话会话内部产生或库调用产生。
5. **夜间/自主维护抽取未接真实来源**：`maintenance.py` 的 `extract_proposals`/`record_self_meeting`/`update_impression` 仍主要是库能力；`code/tools/nightly_brain.py` 当前只运行无 items 的 `run_maintenance()`（suggest_merges + decay），未读真实 livingmemory/对话候选，属后续接线阶段。
6. **淡忘/沉睡/关系网深化未完整落地**：decay 仅将过期 learned soft 标 stale；无 sleeping 状态持久投影/主动提起频率自动降低；归档/恢复为 owner 手动；第三方关系推理/脑图写回属后续阶段。
7. **旧 `relationship.json` 兼容投影仍在**：迁移/初始化后旧文件仍作为兼容只读/projection 保留；`initiative_engine.py` 在无 social 快照时只读回退；`fish_seed.write_seed` 仍写兼容投影但已有账本不会被覆盖；`fish_migrate`/`fishpack` 不打包声纹目录（隐私默认），迁移数据根后声纹不随行。未发现 initialize/configure 回滚已有 owner 账本。
8. **Node 读取快照不验 digest**：`src/social.js` 只做 schema/形状/mtime/size 校验，无 Python 侧 digest 核对；手改合法 JSON 在 Python 下次自愈前可被 Node 消费。损坏/旧 schema/缺失均中性降级已验证。
9. **非社交旧端点仍保留既有通配 CORS**：`/api/today-summary` 等非 social 旧端点仍返回 `Access-Control-Allow-Origin: *`（旧探针实测 `EVIL_LEGACY_/api/today-summary` 200 ACAO *，未含社交称呼/关系/PAD 泄漏）；`/api/prompt-fragment` 已纳入敏感守卫。该既有非社交面若后续要统一收紧可单列，不影响本轮社交调用路径。
10. **测试现状**：全量 `test_social_*.py` 210 OK、Node 定向 268 pass / 0 fail、独立 `recheck_final_*` 全绿；新增测试覆盖 H-6/H-7/H-8/M-6/M-7/M-8/L-1/L-2 与既有 B-1/B-2/H-1…H-5/M-1…M-5。非阻断残漏见 L-3（关系同义词 intro 保守抑制）；全量测试与独立探针未发现其他回归。

### 六、第三轮探针文件（均在 `.out/social-review/`，不写真实 data/）

`recheck_final_core.py`、`recheck_final_seed.py`、`recheck_final_voice.py`、`recheck_final_call.py`、`recheck_final_http.py`、`recheck_final_node.mjs`；产出临时快照 `final_legal_snapshot.json`、`final_conflict_snapshot.json` 供 Node 独立复读。第三轮未修改生产/测试文件，未触碰真实 `data/`。
