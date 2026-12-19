# 02 · 记忆与上下文工程：外部项目对照（2026-12-17）
> **文档状态：research（调研，非当前规范/非必做需求）** · 主题归口见 [DESIGN-INDEX.md](../../DESIGN-INDEX.md)

视角：记忆与上下文工程。目标不是罗列功能，而是找出可以落到 Lysmor（SQLite `livingmemory.db` 单机、CPU-only、成本敏感、插件只读、鱼脑单写者）上的具体机制，并说明哪些前提不成立。

核实约定：
- 源码 = 我抓取并阅读了 raw 源文件；仓库文档 = 我抓取并阅读了仓库内的 md（不是 README 宣传页）；设计文档 = 仓库内 ADR，可能尚未实现；摘要 = 只拿到搜索摘要。
- 未读到实现的地方一律写「未核实」，不补细节。
- 已覆盖清单中的 mem0、graphiti、MemoryOS、Letta、LongMemEval 等本次不重复；以下 6 个仓库均不在清单内。

| 项目 | 核实级别 | 关键证据 |
|---|---|---|
| topoteretes/cognee | 源码 | review_conflicts / feedback / provenance delete |
| basicmachines-co/basic-memory | 源码 | 双时态投影表 + 代际栅栏 |
| asg017/sqlite-vec | 仓库文档 | vec0 语法、KNN 参数；未读 C 实现 |
| supermemoryai/supermemory | 源码 | 版本链、软遗忘字段、确认式删除 |
| NevaMind-AI/memU | 设计文档 | ADR 0004/0024/0025；未读实现 |
| langchain-ai/langmem | 源码（局部） | 增量摘要；长期记忆模块未核实 |

## 1. topoteretes/cognee

① https://github.com/topoteretes/cognee

② 核心机制（证据级别：我读了 raw 源码）
- 失败可重放的冲突复核：`cognee/memify_pipelines/review_conflicts_pipeline.py` 的 `review_conflicts_pipeline(dataset, user, *, entity_ids=None, since=None)`；读事实的任务 `read_entity_facts` 标了 `needs_llm=False`；复核按实体分批，`ConflictReviewResult.failed_entity_ids` 的注释明确说「stamps them so that the next run reviews them again」，`skipped_entity_ids` 收集「单次调用太大而跳过」的实体。
- 反馈权重增量更新：`cognee/memify_pipelines/apply_feedback_weights.py` 的 `apply_feedback_weights_pipeline(..., alpha=DEFAULT_FEEDBACK_ALPHA, batch_size=100, run_in_background=False)`；`cognee/modules/improve/constants.py` 里 `DEFAULT_FEEDBACK_ALPHA = 0.1`；docstring 写明「marks each QA as applied in memify metadata only on full success」。
- 按来源证明删除：`cognee/modules/graph/methods/try_delete_data_by_graph_provenance.py` 的 `try_delete_data_by_graph_provenance(dataset_id, data_id)`，返回 `None` 表示这条删除不由 provenance 路径接管；接管时返回 `SourceRefRemovalResult`，携带「hard-deleted node/edge identities for derived-cache invalidation」。

③ 可借鉴点：在 `code/tools/nightly_brain.py` 一类夜间任务里加一张 `memory_review_queue(doc_id, kind, attempts, last_error, next_attempt_at)`。复核只跑队列里未完成的条目；跑成功才删队列行，失败/跳过只更新 `attempts` 与 `next_attempt_at`。这样「复核」不会每晚全量重扫 25 条并重复花 LLM 调用。

④ 不可照搬的原因：cognee 的删除依赖图存储的 provenance 标记（同文件先查 `unified.supports_graph_provenance_delete()` 与 `stores_provenance_in_graph`），Lysmor 只有 SQLite `documents`，没有图；它的冲突复核与反馈权重都建立在 memify 管道 + 每实体一次 LLM 调用上，CPU-only、成本敏感的单机常驻不划算；再加上图数据库依赖（Kuzu/Neo4j 一类），为 25 条记忆引入这套栈没有收益。

⑤ 对 Lysmor 的启示：先做「失败清单 + 只重跑失败项」的写入/复核骨架，再谈冲突检测；不要在事务里塞 LLM。

## 2. basicmachines-co/basic-memory

① https://github.com/basicmachines-co/basic-memory

② 核心机制（证据级别：我读了 raw 源码）
- 双时态投影：`src/basic_memory/temporal.py` 的 `TimeKind` 只有 `EFFECTIVE / VALID / OCCURRED / DUE / MENTIONED`，注释明确说 `recorded` 故意缺席（记录时间不由作者写，由索引生成）。
- 投影表字段：`src/basic_memory/models/knowledge.py` 的 `MemoryTimeIndex`（表名 `memory_time_index`）有 `time_kind`、`range_axis`、`lower_value`、`upper_value`、`lower_inclusive`、`upper_inclusive`、`is_empty`、`extractor`、`source_text`、`assertion_metadata`；`CheckConstraint` 限定 `range_axis IN ('date','instant')`；边界存成定宽文本，注释给的理由是 SQLAlchemy 的 SQLite `DateTime` 会静默丢掉 offset。
- 代际栅栏：`src/basic_memory/repository/memory_time_index_repository.py` 的 `replace_assertions_for_generation(session, *, entity_id, generation, assertions)` 先查 `current_relation_generation_statement`；若当前代际已更新，返回 `TemporalGenerationWriteResult(generation_is_current=False)`，并且「leave every existing row untouched」，不删不写。
- 限定符语法：`src/basic_memory/markdown/temporal_qualifier.py` 支持 `@effective[2026-06-10,2026-07-27)`、`@occurred:2026-07-27`、`@occurred:"June 10, 2026"`；相对时间（如 `@occurred:"2 days ago"`）被拒绝，理由是「含义随日历移动」。

③ 可借鉴点：给 `documents` 加一张派生表 `memory_time_index(doc_id, time_kind, range_axis, lower_value, upper_value, lower_inclusive, upper_inclusive, source_text)`，写入时建议新增 `documents.text_sha`（迁移列，正文 SHA256，算法与 `memory_ledger.py` 一致）当 `generation`：只有当前 `text_sha` 匹配才允许替换该 doc 的投影行。注入时把 `source_text` 原样带出，用户问「她为什么记得这个」时有原话可指。

④ 不可照搬的原因：basic-memory 的事实源是 Markdown 文件，索引可以整库重建；Lysmor 的事实源就是 SQLite，投影表天然有「第二事实源」风险。它要求人按语法书写限定符（聊天记忆没有作者），并依赖 `dateparser` 解析自然语言日期；`EFFECTIVE/VALID/OCCURRED/DUE` 的语义区分对伴侣对话过重。

⑤ 对 Lysmor 的启示：只先落 `time_kind='mentioned'` 的「绝对时间 + 原话」投影，不要一次做五类时间语义。

## 3. asg017/sqlite-vec

① https://github.com/asg017/sqlite-vec

② 核心机制（证据级别：我读了仓库内文档 raw 文件；未读 C 实现）
- `vec0` 虚表声明：`create virtual table vec_chunks using vec0(document_id integer primary key, contents_embedding float[768], label text, +contents text)`；metadata 列最多 16、partition key 最多 4、auxiliary 列（`+` 前缀）最多 16（`site/features/vec0.md`）。
- KNN 形态：`WHERE contents_embedding MATCH :query AND k = 10`；metadata 的 WHERE 只支持 `= != > >= < <=`，partition key 只吃 `=`；文档明确警告每个 partition key 值最好有上百条向量，否则 over-sharding 反而更慢（同文件）。
- 距离函数：列级写 `distance_metric=cosine` 可覆盖默认 L2（`site/features/knn.md`）；标量函数有 `vec_distance_cosine(a,b)` 与 `vec_distance_L2(a,b)`（`site/api-reference.md`）。
- 本地核实：本机 Node v22.23.4 的 `node:sqlite` 暴露 `loadExtension` 与 `enableLoadExtension`（我执行了 `node -e` 探测）；但插件当前是 `new DatabaseSync(file, {readOnly:true})`，没有加载任何扩展（`dsh-plugin/lysmor-companion/lib/memory.js`）。

③ 可借鉴点：在鱼脑侧（Python，`pip install sqlite-vec`）建独立文件 `data/livingmemory/memory_vec.db`，表 `vec0(doc_id integer primary key, kind text, +text)`，`distance_metric=cosine`；按 `kind`/`status` 做 metadata 过滤；插件继续只读 `documents` 真值库，向量库坏了可重建。检索融合放在鱼脑 `/api/search`：FTS5 的 BM25 名次与向量距离名次做 RRF，而不是在插件里 `instr(lower(text), ?)` 全表扫。

④ 不可照搬的原因：README 自述 pre-v1、会有 breaking changes；Windows 需要随包分发匹配架构的 DLL；25 条记忆上向量检索的收益接近零，真正成本在 embedding——CPU-only 本地模型慢，云 API 花钱；partition key 在 25 条规模会把索引切碎。

⑤ 对 Lysmor 的启示：向量是「记忆 >500 条且 FTS 召回明显不够」之后的优化项；现在先把 FTS5 + 时间衰减 + 重要性的排序做对。

## 4. supermemoryai/supermemory

① https://github.com/supermemoryai/supermemory

② 核心机制（证据级别：我读了 raw 源码）
- 记忆条目的版本/遗忘字段：`packages/memory-graph/src/api-types.ts` 的 `MemoryEntry` 有 `version`、`parentMemoryId`、`rootMemoryId`、`isLatest`、`isForgotten`、`forgetAfter`、`forgetReason`、`relation`（取值 `updates` / `extends` / `derives`）、`updatesMemoryId`、`nextVersionId`。
- 版本链构建：`packages/memory-graph/src/canvas/version-chain.ts` 的 `VersionChainIndex.getChain` 先沿 `parentMemoryId` 回溯到 root，再沿 children 向前；源码注释写明「Version chains are linear (each memory has one parent)」，出现分叉时「only the first branch (by document order) is included」；单条链（长度 ≤1）返回 `null`。
- 确认式删除：`apps/mcp/src/server/tools/forget-memory.ts` 的 `forgetMemory`，`MAX_IDS = 100`、`CANDIDATE_LIMIT = 5`；只有候选里存在 `text === content` 的精确匹配才直接删，否则返回带 `similarity` 的候选并要求「call forget_memory again with the ids」。

③ 可借鉴点：`documents.metadata` 增补 `root_doc_id`、`parent_doc_id`、`version`、`is_latest`、`forget_after`、`supersedes`；记忆页签按 root 画版本链，默认只注入 `is_latest=1` 且 `forget_after` 未过期的条目；「清空/忘记」做成两步：先返回相似候选（含相似度与 doc_id），再按 id 执行。

④ 不可照搬的原因：supermemory 是云 API + 自托管应用（仓库内为 `apps/web`、`apps/mcp` 等），记忆图组件依赖 `POST /ns/{namespace}/graph` 的分页接口；版本链源码把「线性单亲」写死，Lysmor 的承诺/边界类记忆经常分叉（同一件事的多个并行版本），照搬会把分叉折叠成一条并丢掉其余分支。

⑤ 对 Lysmor 的启示：先加 `is_latest` 与 `supersedes` 两个字段就够用，不要先做完整版本树；遗忘先做软状态（`is_forgotten` + 原因），物理删除单独审批。

## 5. NevaMind-AI/memU

① https://github.com/NevaMind-AI/memU

② 核心机制（证据级别：我读了 raw 设计文档 ADR；未读实现代码）
- 目录差量同步：`docs/adr/0004-workspace-memorize-and-memory-file-system.md`（Status: Accepted）描述 `blob/folder.py` 做 scan / manifest / diff，新增 `memorize_workspace(folder)` 按 add/modify/delete 差量同步、对过期记忆 cascade-delete，并循环调用未改动的 `memorize`；导出树为 `resource/`、`memory/`、`skill/`，根索引是 `INDEX.md` / `MEMORY.md` / `SKILL.md`。
- 清空语义：`docs/adr/0024-memory-clearing-through-commit.md`（Status: Proposed）提出提交空 body：旧 segment 被移除、DB 记录与 metadata 保留、本地 Markdown 镜像删除，并明确写「Database identity retention is not body history retention」「This proposal adds no recovery guarantee」。
- 显式确认：`docs/adr/0025-explicit-empty-memory-markdown.md`（Status: Proposed；implemented for review）要求空 body 时 frontmatter 恰好一个 `empty: true`；缺失、`false`、带引号、重复都会在调用后端前拒绝；成功后原子移除该字段；后端失败保留文件、ack 与 pending run 供重试。

③ 可借鉴点：给「清空某条记忆」加一次性确认 token（例如 `confirm: "empty:<doc_id>"`），成功才消费，失败保留待重试状态；备份恢复按 manifest 差集删除时，只删「快照里存在、当前不在」的 `doc_id`，绝不按「当前列表里没有」反推删除。

④ 不可照搬的原因：0024/0025 仍是 Proposed，不能当作线上行为；memU 有本地 Markdown 镜像 + 云端 commit 协议，Lysmor 的插件对记忆库只读，没有 commit 通道；它的差量同步假设「目录是事实源」，而 Lysmor 是「SQLite 是事实源、没有镜像」。

⑤ 对 Lysmor 的启示：删除必须先证明「这是有意清空」，不能把空值/缺失当删除信号；这条判断可以直接写进鱼脑的删除 API 契约。

## 6. langchain-ai/langmem

① https://github.com/langchain-ai/langmem

② 核心机制（证据级别：我读了 raw 源码，仅 short_term/summarization.py）
- `src/langmem/short_term/summarization.py` 的 `summarize_messages(messages, *, running_summary, model, max_tokens, max_tokens_before_summary=None, max_summary_tokens=256, token_counter=count_tokens_approximately, ...)`；若 `max_summary_tokens >= max_tokens` 直接 `raise ValueError`。
- `RunningSummary(summary, summarized_message_ids, last_summarized_message_id)` 记录已总结过的消息；传入 `running_summary` 时只处理「未被总结过」的消息，已有摘要走 `DEFAULT_EXISTING_SUMMARY_PROMPT` 扩展。
- 事实边界：main 分支 tree 共 121 条目，其中没有 `src/langmem/knowledge/memory_manager.py`；README 提到的 background memory manager 在当前分支的实现我未核实，因此不对其长期记忆管理作机制断言。

③ 可借鉴点：把 600 字符注入改成「最近 5 条 + 1 条滚动摘要（≤120 字符）」；摘要结构里存 `covered_doc_ids` 集合，每次只把新 `doc_id` 并入摘要，避免重复总结同一批记忆。

④ 不可照搬的原因：摘要要额外 LLM 调用，且它的簿记依赖 LangGraph 的消息 id；Lysmor 的压缩发生在 DSH 宿主会话层，插件只控制注入片段，自己维护对话摘要会与宿主 compaction 打架。

⑤ 对 Lysmor 的启示：如果做摘要，只做「记忆摘要」（对 documents 的滚动归纳），不做「对话摘要」。

## 【跨项目结论】

1. 单机 SQLite 场景下，防重放靠的是「代际栅栏或已应用标记」，不是重试次数。basic-memory 用 `generation_is_current` 拒绝过期替换，cognee 用「only on full success」的 applied 标记，langmem 用 `summarized_message_ids`。可反驳方式：若某个系统只靠 `INSERT OR REPLACE` + 幂等键就能在并发/重放下保持正确，这条不成立。

2. 可解释性来自保存原始措辞与来源指针，而不是相似度分数。basic-memory 存 `source_text`（作者原话）并让搜索结果用它解释；cognee 的删除返回被硬删的 node/edge 身份；supermemory 每个记忆带 `sourceAddedAt` / `sourceRelevanceScore`。可反驳方式：若用户从不追问「你为什么记得这个」，这条价值主张不成立。

3. 删除在这些项目里普遍被设计成软状态或显式确认，物理删除只发生在可证明的派生数据上。supermemory 有 `isForgotten` / `forgetAfter`，memU 清空后保留 DB 记录与 metadata、只删 segment 与镜像，cognee 只在 provenance 可证明时硬删节点。可反驳方式：若出现一个把「用户说忘掉」直接物理删主记录、且不保留身份的系统并被证明更好，这条不成立。

4. 版本链/双时态不需要图数据库：basic-memory 用一张文本化边界 + 索引的 `memory_time_index`，supermemory 用 `parentMemoryId` + `version` 就画出链。可反驳方式：若在 10 万条以上、频繁分叉的记忆上这套标量方案查询不可用，这条不成立。

5. 六个项目没有一个给出「关系连续性」的可计算指标；都退化为时间衰减 + 相似度 + 静态画像。可反驳方式：若某个项目提供了跨会话关系连续性的量化评估并被独立复现，这条不成立。

## 【可能击穿 Lysmor 的失败模式】

1. 假设「documents 表就是唯一事实源」：一旦加 `memory_time_index` 或向量投影表，双写漂移没有栅栏。触发条件是鱼脑写入成功、投影写入失败（或反向）。后果是召回按过期投影过滤，用户听到「她记得」但内容是错的。早期信号：`memory_ledger.py --verify` 仍绿，因为它只校验 `documents.text` 的 SHA256，不校验投影。

2. 假设「插件只读就不会破坏记忆」：若为了检索性能在插件侧建索引/缓存库，就出现跨进程读-写。`node:sqlite` 是实验特性，插件与鱼脑各自打开 `livingmemory.db`（WAL/锁），备份脚本再插一脚。后果是偶发 `SQLITE_BUSY` 被降级成「记忆库不可读」，注入变成「不要假设她记得什么」。早期信号：日志里 `readMemoryContext` 的 `ok:false` 增多，但库其实完好。

3. 假设「5 条 / 600 字符足够」：`renderMemoryContext` 取的是 `ORDER BY id DESC LIMIT 8` 再 slice 5，`importance` 读出来但没参与排序；一旦用户刚纠正过一条 id 较小、但语义更关键的承诺，它会被新写入的碎记忆挤出注入。后果是关系连续性断裂，且模型会自信地说「只记得这些」。早期信号：注入末尾的「另有 N 条未注入」长期大于总条数的一半。

4. 假设「删除 = 删行」：`memory_ledger.py` 把「被改掉的那条」记为 `retired` 是合法消失，但**直接删行**会让 `--verify` 判成丢条、退出码 1；同时 FTS 索引、`documents` 与备份三处不一致。触发条件是用户要求「忘掉这件事」而实现走 `DELETE FROM documents`。后果是夜间校验红灯、备份不敢覆盖，最后有人把校验关掉。早期信号：`retired` 记录为 0，但文档数下降。

5. 假设「鱼脑是唯一写者」：迁移脚本、备份恢复、DSH 会话侧的工具写入都可能绕过鱼脑。没有幂等键（`doc_id` 之外的唯一约束）与代际栅栏时，重放会产生重复记忆，ledger 会把重复当新增（哈希不同、条数增加），一年后无法区分「她真的又经历了一次」与「同一段被写了两遍」。早期信号：同一 `doc_id` 前缀/同一正文哈希出现多条。

## 未核实清单

- supermemory README 的 benchmark 数字（95% Recall@15 等）未核实，本文未采用。
- memU 的 ADR 0024/0025 标注为 Proposed（0025 为 implemented for review），不是已发布行为。
- langmem 的长期记忆管理（background memory manager）在当前 main 分支未找到实现，未核实。
- sqlite-vec 的 C 实现与量化细节未读；SQL 语法与参数来自仓库内文档。
- cognee 的图数据库后端选择（仓库内确有 `kuzu` 与 `neo4j_driver`）与部署成本未实测，只按源码中的条件分支判断。
- 候选 memodb-io/memobase 的 raw README 两次抓取失败（ECONNRESET），未采用，故本文不含该项目。
