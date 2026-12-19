# Lysmor 设计 v3（外部调研驱动，经对抗性审查修订）—— 25 个 GitHub 项目对照、17 条设计增量与审查记录
> **文档状态：canonical（当前有效设计/规范）** · 导航见 [DESIGN-INDEX.md](DESIGN-INDEX.md)；范围：17 条增量中未被 v4 覆盖的裁定；通话/分支/全双工/重构以 v4 文档为准

- 版本：v3 定稿（2026-12-17，经 A1–A7 共 7 轮对抗性审查，其中 A7 为收敛确认且 0 条；修订记录见 §8）
- 作用域：Lysmor = DSH 宿主会话（大脑）+ `lysmor-companion` 插件（桥/工具/页面）+ Python 鱼脑（记忆/状态/主动性/语音）+ 两个前端（插件面板、视频通话页）
- 前置文档：`docs/design-optimal-architecture-2026-12-16.md`（v2）、`docs/design-final-architecture-2026-12-16.md`（v2 定稿，含 §4 既有 27 项调研与 §6 R5–R12）
- 原始调研证据：`docs/research/ext-2026-12-17/01-persona.md`、`02-memory.md`、`03-realtime.md`、`04-host.md`
- 对抗性审查原文：`docs/review/adv-2026-12-17-A1.md` … `A7.md`（7 份，全文在 `docs/review/`）
- 本文定位：**不推翻 v2 的结构，只做「调研驱动」的增补与修正**；凡与 v2 冲突处，本文给出冲突点、证据与取舍，不静默改写。

## 0. 怎么读这份文档（可独立阅读的最小路径）

1. 想快速知道结论 → §1（一页结论）。
2. 想核对「她现在到底是什么样」→ §2（基线事实，全部可在仓库里 grep 到）。
3. 想知道调研怎么做的、哪些不可信 → §3（方法、核实级别、失败边界）。
4. 想看 25 个项目 → §4（按四个视角分组，每项五字段）。
5. 想看跨项目判断 → §5（C1–C12，每条带反证条件）。
6. 想看「调研到底改了什么设计」→ §6（D1–D17，每条含证据、改法、代价、验收、被放弃的替代）。
7. 想看「怎么被反驳、哪条被放弃」→ §8（对抗性审查逐轮记录）。
8. 想知道「还有哪些不能当事实」→ §10（剩余假设与风险）。

约定：`[源码]` = 抓取并读了 raw 源文件；`[仓库文档]` = 读了仓库内 md；`[README]` = 只读 README；`[摘要]` = 只有检索摘要；`[未核实]` = 明确未拿到证据，不得当结论使用；`[实测]` = 本轮在本仓库执行的命令结果。行号为抓取/执行当日快照。

## 1. 一页结论

**结论一：v2 的结构（人格只读分层 / 记忆单写者 + 追加日志 / 打断分层 / 宿主声明式降级）没有被 25 个项目推翻；但实现与自己声明的规则之间有 9 处可复现的实证缺陷，其中 3 处是 P0 级。**

| ID | 缺陷（证据见 §2） | 后果 |
| --- | --- | --- |
| B1 | 插件面板 `motion` 默认 priority=3 = 库枚举的 `FORCE`，另有一处硬编码 3（`live2d.js:156`、`client.js:2034/2042`） | 默认每次动作都无条件打断当前动作；传 1 被当 IDLE 挡掉 |
| B2 | 视频通话页 `moodface.js` 每 600ms 把 `PARAM_EXP2..8` 全置 0 再写（`:120/:132`） | 与口型/眨眼并发时三方抢写 → 表情抽搐 |
| B3 | 鱼脑记忆衰减是**乘性** `0.995^小时 × (0.5+importance)`（`memory_recall.py:249-300`；半衰期约 **5.8 天**），而 v2 §3.2.4 写的是线性的 `0.5×相关+0.3×重要度+0.2×exp(-ageDays/30)`（半衰期约 20.8 天） | 90 天前的记忆因子约 1.8e-5——「她记得三个月前的承诺」在数学上不可能，无论 importance 多高 |
| B4 | FTS 索引只有 rowid 1–15（覆盖 id 1–15），`documents` 25 行（`[实测]`）；根因是**生产代码 0 处写 FTS**、也无触发器 | 最新 10 条 active 记忆（id 16–25）从未进索引：她「记不住最近的事」是索引从来没有维护者，不是记忆质量问题 |
| B5 | `memory.js:63/97` 不过滤 `metadata.status`；库里 3 条 `duplicate` 是 id 1/3/4（最旧，`[实测]`） | 它们不在 `id DESC` 注入窗口内，但**被 FTS 覆盖**（rowid 1–15），会污染鱼脑召回；任何按时间正序/全量检索的路径都会带出重复 |
| B6 | `beliefs.jsonl` 的 `evidence: []`、`traits.json` 的 `history: []` 恒空（`[实测]`）；而 `persona_guard.py:186` 已假设 `evidence[0].mem_id` 形状 | 「你为什么变了/为什么这么想」答不出来；改坏无法回滚 |
| B7 | `package.json` 无 `engines.dsh`（`[实测]`）；宿主会读 `engines.dsh` 并拒绝不匹配（v2 V10 已证，`plugin-compatibility.ts:55-61`） | 我们的清单没写 → 宿主没有依据拒载 → 升级后只会随机报错 |
| B8 | `make_backup.py` 只备份 `livingmemory.db`，不含 `data/state/persona/`（`[实测]`） | 人格文件丢失不可恢复；与 v2 §7 #8 的「建议纳入快照」相比，现状是**完全没有** |
| B9 | `resilience.js:5` 的 `withBudget` 只回 `{ok:false, timedOut:true}` | 超时与拒绝连接不可区分；冷启动慢会被判「她坏了」 |

**结论二：两个前端、两套 Live2D 驱动，修复必须分开落点。** 插件面板用 `client.js`，已有 `beforeModelUpdate` 参数引擎（`:1962`），模型是 `c_0120`；视频通话页用 `code/video/static/live2d/*`，其 `moodface.js` 没有钩子、靠 600ms 重刷，模型路径是 `/static/live2d/companion_full/model3.json`（**不在仓库内**）。把两处当成一处修，会把插件面板的表情改没（库每帧 `loadParameters()` 会覆盖帧外写入——这正是插件面板必须用 `beforeModelUpdate` 的原因）。

**结论三：端点检测目前只有单层 VAD，两层判定是条件项，不是现在就能上的方案。** 插件面板 VAD 参数 `threshold .045 / silenceMs 700 / minSpeechMs 350`（`client.js:2245`），静音即停录、送 ASR，**没有 partial ASR**。所以「无模型时降级为词表 + 最短语音时长」在当前管线里拿不到文字——两层判定只能等 partial ASR 存在后启用，或者先在客户端实现「700ms 静音后 1.5s 可续说」的误切恢复。

**结论四：「打断」的行业共同盲区正是 Lysmor 已知的那个风险。** Vocode 只把 chunk 标 `INTERRUPTED`、TEN 只向 RTC 发 `flush`，都不保存「已生成未播放的文本」。所以「宿主 turn 继续跑完」不是实现 bug，而是这类架构的共同缺口。不改历史（DSH session log 是不可变事实源），改为 `played_ms` 计量 + 下一轮一次性提示（v2 已有 `interruptNote`）。但中文的 stop 词表必须用「句首/独立短句 + 后接停顿」组合判据——「别停」「等一下我想想」里都有停/等。

**结论五：外部项目无法为「一个身体、一个声音」提供参照。** 25 个项目里没有任何一个把「谁能生成角色的话」做成可执行门禁；这是 Lysmor 自定契约（`src/single-brain.js` + 源码扫描测试）。但这条契约也约束了人格评测：**不得新开 `purpose:'eval'` 让评测模型生成她的台词**（那正是契约禁止的第二张嘴）——评测只能在 W1 会话内执行，或离线复用她已产生的回复做标注。

**结论六：本轮共 17 条设计增量，6 条 P0（正确性），7 条 P1，4 条 P2。** 其中 5 条在对抗性审查后被**降级或改写**、4 条被**放弃**（记录在 §8）。最重要的取舍：不引入图数据库、不引入向量库、不引入子进程沙箱、不上 WebRTC、不把 Smart Turn 当当前离线可上的方案、不把 LLM 评审接进 CI。

## 2. 基线：她现在的真实状态（可 grep 核对）

> 本节所有条目都在本仓库文件里，行号为 2026-12-17 快照。凡标 `[实测]` 的是本轮亲自执行的命令结果。

### 2.1 三层结构与代码规模

| 层 | 位置 | 事实 |
| --- | --- | --- |
| 大脑 | DSH 宿主会话 | 唯一能生成「她的话」的地方（`SPEAK_SITES` 的 W1/W2；W3 工具输出不朗读不进人格） |
| 桥/工具/页面 | `dsh-plugin/lysmor-companion/` | `src/` 19 个模块、8,825 行（`[实测]` `wc -l`）；`tests/` 36 个文件；`lib/` 构建产物 |
| 鱼脑 | `code/`（Python）+ `runtime/fish_runtime/lifekernel/` | 记忆召回 `memory_recall.py`、身份文件、生命面板、ASR/TTS 桥、主动性 |
| 前端 A | 插件面板 `src/client.js`（2,950 行） | Live2D 模型 `c_0120`；`beforeModelUpdate` 参数引擎（:1962）；VAD（:2245）；`model.motion` 调用（:2034/:2042） |
| 前端 B | 视频通话页 `code/video/static/` | Live2D 模型 `/static/live2d/companion_full/model3.json`（**不在仓库**）；`moodface.js` 600ms 清写；`live2d.js` 音量驱动口型 |

### 2.2 单脑契约（不可动摇）

```js
// src/single-brain.js（原文）
SPEAK_SITES = [W1 宿主主轮, W2 cue→followup, W3 工具输出]
LLM_PURPOSES = ['summary','title','screen-note','embedding','other']
classifyLlmPurpose('dialogue'|'chat'|'reply') -> { ok:false, code:'dialogue-forbidden' }
```

含义：任何「代理调用」若 purpose 是 dialogue/chat/reply，一律拒绝。本文所有设计增量都不得破坏它——包括人格评测（见 D13 的改写）。

### 2.3 记忆与投递（含实测数字）

| 项 | 事实（含证据） |
| --- | --- |
| 存储 | SQLite `data/livingmemory/livingmemory.db`，`documents` 表 **25 行（id 1–25）**；`livingmemory_memories_fts` **15 行（rowid 1–15）**（`[实测]`） |
| 写入点 | `documents` 有 **4 个生产 INSERT**（`memory_consolidate.py:102`、`standalone_webchat.py:1179`、`runtime/fish_runtime/tools/memory_correct.py:85`、`code/tools/persona_guard.py:258`）+ **8 个生产 UPDATE**（`persona_guard.py:97/122/149/244`、`memory_correct.py:74`、`memory_claim.py:135`、`migrate_memory_meta.py:23`、`memoryrhythm/rhythm.py:250`），共 12 个写入点（`[实测]` grep，排除 tests）；**生产代码 0 处写 FTS**，全仓唯一 FTS 写入在 `tests/test_recall_recency.py:46`；`sqlite_master` 无触发器（`[实测]`） |
| `status` 分布 | `active` 22、`duplicate` 3（`[实测]`） |
| `tier` 分布 | 25 条全部 `M2`（`[实测]`）——**M0/M1 在生产数据里不存在**，写作侧恒写 M2 |
| metadata 实际字段 | `source / importance / status / create_time / channel / at / mood_snapshot / tier / mode / valid_from / heat`（`[实测]` 取最近 2 行） |
| 插件读法 | `memory.js:63` `SELECT ... ORDER BY id DESC LIMIT ?`；`:97` 关键词分支用 `instr(lower(text), ?)`；**无 status 过滤**（`[实测]` grep 无命中）；`importance` 读出（:66-68）但不参与排序 |
| 鱼脑召回 | `memory_recall.py:249-300` `_apply_recency_importance`：`score = 原始分 × 0.995^age_hours × (0.5+importance)`（半衰期 ≈138h ≈5.8 天）；`recall(mode='hybrid')` 是多路**词法** FTS（memories 1.0 / graph 0.9 / atoms 0.8），源码注释写明「不是语义模型」；另有反刍防护（负情绪时对当时也负情绪的记忆降权） |
| 注入预算 | v2：条数 ≤5、字符 ≤600；插件 `renderMemoryContext` 按 id 倒序取最近 N（与 v2「插件只取最近 N 摘要、语义召回在鱼脑」的分工一致） |
| 投递 | `outbox.js`：`turnId = sha1(sid|turn|assistantText)[:16]`，append+fsync 后 2xx 才推进 cursor；永久 4xx 进 `dead.jsonl`；分片 5MB×5 |
| 删除 | 全仓 **没有** `DELETE FROM documents`（`[实测]`）；`memory_ledger.py` 已有 `retired` 概念（:7/:16/:132） |
| 人格文件 | `data/state/persona/`：`identity.txt`、`identity_anchor.txt`、`traits.json`（`history: []`）、`beliefs.jsonl`（`evidence: []`）、`persona_origin_events.jsonl`（`[实测]`） |
| 备份 | `code/tools/make_backup.py` 只处理 `data/livingmemory/livingmemory.db`，不含 `data/state/persona/`（`[实测]`） |

### 2.4 形象与表情（两个前端，两套事实）

| 项 | 插件面板（前端 A） | 视频通话页（前端 B） |
| --- | --- | --- |
| 代码 | `dsh-plugin/lysmor-companion/src/client.js` | `code/video/static/live2d/live2d.js`、`moodface.js`、`live2d2.js` |
| 模型 | `assets/live2d/model/c_0120.model3.json` | `/static/live2d/companion_full/model3.json`（不在仓库） |
| 动作 | `live2d.js:156` `clampInt(b.priority, 1, 3, 3)` → `client.js:2034` `model.motion(group, index, Number(item.priority) \|\| 3)`；`:2042` 硬编码 `model.motion(action, 0, 3)` | 无 `model.motion` 调用（`[实测]` grep 无命中） |
| 表情 | `beforeModelUpdate` 钩子内按 preset → hold → anim → look 顺序写（`client.js:1962`）；`PARAM_EXP` 在该文件 0 次命中（`[实测]`） | `moodface.js:24` `CLEAR_KEYS = PARAM_EXP2..8`；`:120` 先全置 0 再写；`:132` `setInterval(() => paint(want), 600)` |
| 口型 | — | `live2d.js` 按音量写 `ParamMouthOpenY`；`moodface.js` 注释明确不碰 `PARAM_EXP1`（怕影响说话） |
| 库 | `assets/live2d/lib/index.min.js`（与视频页同 md5，未分叉） | 同左 |
| 库枚举 | `MotionPriority { NONE=0, IDLE=1, NORMAL=2, FORCE=3 }`（子代理读 `MotionState.ts` `[源码]`）；`FORCE` = 无视当前优先级 | — |

### 2.5 语音与打断

| 项 | 事实 |
| --- | --- |
| 播放 | 浏览器 WebAudio 专用 AudioContext（v2 §3.4.5） |
| 采集与端点 | 插件面板 VAD：`threshold 0.045 / duringSpeech 0.09 / silenceMs 700 / minSpeechMs 350 / maxSegmentMs 15000 / intervalMs 80`（`client.js:2245`）；静音即停录、送 ASR；**无 partial 转写** |
| 打断三层 | duck 0.5s → `AudioContext.suspend` 2s → 2s 后 commit；backchannel(<400ms) 只 duck |
| 诚实标注 | P0 明确半双工，不宣称全双工；TTS/ASR 走云端 MiMo |
| 未核实 | MiMo 是否返回 incremental partial、首字延迟；AEC 在目标设备上的实际效果；`first_audio_ms` 全仓无打点（`[实测]` grep 零命中） |

### 2.6 已知缺陷清单（按严重度排序，均已实测）

| ID | 缺陷 | 证据 | 严重度 |
| --- | --- | --- | --- |
| B3 | 鱼脑召回衰减数学与 v2 不一致且过快（半衰期 5.8 天） | `memory_recall.py:249-300` vs v2 §3.2.4 | 高 |
| B4 | FTS 索引只有 15 行，最新 10 条 active 不在索引；根因是 0 个生产 FTS 写入点、无触发器 | `[实测]` grep + sqlite | 高 |
| B5 | `status=duplicate` 3 条（id 1/3/4）不过滤 | `[实测]` sqlite + `memory.js:63/97` | 中高（不在注入窗口，但污染 FTS 召回） |
| B1 | 动作默认 priority=3=FORCE，无条件打断 | `live2d.js:156` + `client.js:2034/2042` | 高 |
| B2 | 视频页 600ms 清写表情 | `moodface.js:120/132` | 高（视频页） |
| B6 | 信念无证据、特征无历史 | `beliefs.jsonl` / `traits.json` `[实测]` | 中高 |
| B7 | 无 `engines.dsh`，宿主无法拒载 | `package.json` `[实测]` | 中 |
| B8 | 人格文件不在备份内 | `make_backup.py` `[实测]` | 中（不可恢复） |
| B9 | 超时与拒绝连接不可区分 | `resilience.js:5` | 中 |

## 3. 方法：怎么调研的、哪些不能当事实

### 3.1 分组与分工

用 4 个并行子代理，每个只拿一个视角，彼此**不共享**中间结论（减少互相锚定），最后在我这一侧汇总并交叉质疑：

| 组 | 视角 | 产出 | 项目数 |
| --- | --- | --- | --- |
| 01 persona | AI 人格 / 虚拟角色：角色卡生态、人格审计、表情驱动、一致性评测、关系建模 | `01-persona.md`（45,192 B） | 6 |
| 02 memory | 记忆与上下文：写入可靠性、时间语义、检索融合、预算压缩、删除语义 | `02-memory.md`（18,592 B） | 6 |
| 03 realtime | 实时语音/视频：端点、打断、半双工代价、流式 TTS、AEC、口型 | `03-realtime.md`（30,950 B） | 8 |
| 04 host | 插件宿主：扩展契约、版本门禁、失败隔离、权限、多通道 | `04-host.md`（18,183 B） | 5 |

合计 25 个 GitHub 仓库，**全部不在 v2 §4 已覆盖清单内**（SillyTavern / AIRI / Open-LLM-VTuber / Letta / ChatDollKit / Graphiti / MemoryOS / mem0 / Pipecat / LiveKit / Moshi / Open WebUI / VS Code / Temporal 等一个都没用作主项目）。

### 3.2 取证方式与其偏差

- 主通道：`gh api` 的 GitHub Contents API + `Accept: application/vnd.github.raw` 取默认分支文件原文（persona/host 组）；`api.github.com` 仓库树与 raw 文件（memory/realtime 组）。
- **偏差 1**：本机 `raw.githubusercontent.com` 直连被阻断（ECONNRESET/443 超时），`git clone` 同样失败。因此所有人读的是**默认分支当前快照**，不是历史提交——凡「某特性哪版引入」一律未核实，本文不写。
- **偏差 2**：未认证 `api.github.com` 60 次/小时即被限流，之后全部走已认证 `gh`。
- **偏差 3**：四个组只看了一个快照，star/最后 push 只用于判断「是否停更」，不用来判断生态健康。
- 我方复核：对 4 条将直接驱动设计决策的仓库内事实（B1/B2/B3/B5）执行了独立 grep 复核，结果与子代理一致（§2.4/§2.6）；对外部项目的行号不做二次抓取，标注为「抓取当日快照」。

### 3.3 核实级别的使用规则

| 级别 | 含义 | 本文如何使用 |
| --- | --- | --- |
| `[源码]` | 读了 raw 源文件，引用标识符或行号 | 可支撑设计决策 |
| `[仓库文档]` | 读了仓库内 md/ADR（可能是提案，未实现） | 只支撑「设计意图」，不支撑「运行时行为」 |
| `[README]` | 只读 README | 只用于「它自称什么」，数字一律标「声称」 |
| `[摘要]` | 只有检索摘要 | **不进结论**，只用于找候选 |
| `[未核实]` | 没拿到证据 | 明确列出，不得替代为猜测 |

本轮被降级的典型例子：memU 的 ADR 0024/0025 是 `Proposed`/`implemented for review`，因此「清空记忆保留 DB 记录」只作为**设计思路**，不作为它已上线行为；lipsync-2d 是创建 2 天、0 star 的仓库，benchmark 全部标「README 声称」，不作选型依据。

## 4. 项目调研清单（25 个 GitHub 仓库，按视角分组）

总表先给「一句话价值」，逐项五字段在后面。**「可借鉴」都落到 Lysmor 的具体文件或行为，「不可照搬」都写技术前提，不写「有局限性」这种废话。**

| # | 仓库 | 视角 | 核实 | 一句话价值 |
| --- | --- | --- | --- | --- |
| 01 | [joonspk-research/generative_agents](https://github.com/joonspk-research/generative_agents) | 人格 | 源码 | 三因子检索有显式权重，relevance 最高、recency 最低 |
| 02 | [a16z-infra/ai-town](https://github.com/a16z-infra/ai-town) | 人格 | 源码 | 反思产物必须带「哪几条记忆支撑」的 id |
| 03 | [pixiv/three-vrm](https://github.com/pixiv/three-vrm) | 人格 | 源码 | 表情冲突用 override 三态 + 乘法抑制 |
| 04 | [guansss/pixi-live2d-display](https://github.com/guansss/pixi-live2d-display) | 人格 | 源码 | 动作优先级 4 档 + 两阶段 reserve（我们已在用却绕开了） |
| 05 | [sotopia-lab/sotopia](https://github.com/sotopia-lab/sotopia) | 人格 | 源码 | 可信度拆成自然度/一致性两个量纲，私密泄露单独计分 |
| 06 | [Eas00000n/persona-loop](https://github.com/Eas00000n/persona-loop) | 人格 | 源码-文档 | 评测可信度来自密封集与区间，不来自维度数量 |
| 07 | [topoteretes/cognee](https://github.com/topoteretes/cognee) | 记忆 | 源码 | 失败实体打标，下轮只重跑失败项 |
| 08 | [basicmachines-co/basic-memory](https://github.com/basicmachines-co/basic-memory) | 记忆 | 源码 | 双时态投影 + 代际栅栏防过期写 |
| 09 | [asg017/sqlite-vec](https://github.com/asg017/sqlite-vec) | 记忆 | 仓库文档 | vec0 虚表语法与 16/4/16 上限（现在还不需要） |
| 10 | [supermemoryai/supermemory](https://github.com/supermemoryai/supermemory) | 记忆 | 源码 | 版本链字段 + 两步确认式遗忘 |
| 11 | [NevaMind-AI/memU](https://github.com/NevaMind-AI/memU) | 记忆 | 设计文档 | 空 body = 显式清空，缺失不等于删除 |
| 12 | [langchain-ai/langmem](https://github.com/langchain-ai/langmem) | 记忆 | 源码(局部) | 滚动摘要记 summarized_ids，只总结未总结过 |
| 13 | [pipecat-ai/smart-turn](https://github.com/pipecat-ai/smart-turn) | 实时 | 源码 | 语义 turn-completion 分类器，补 VAD 的语义缺口 |
| 14 | [snakers4/silero-vad](https://github.com/snakers4/silero-vad) | 实时 | 源码 | VADIterator 的双阈值滞回与 30ms pad |
| 15 | [vocodedev/vocode-core](https://github.com/vocodedev/vocode-core) | 实时 | 源码 | 打断敏感度分档 + ≤3 词当 backchannel |
| 16 | [TEN-framework/ten-framework](https://github.com/TEN-framework/ten-framework) | 实时 | 源码 | 打断是显式事件，但只 flush RTC 不存未听文本 |
| 17 | [kyutai-labs/delayed-streams-modeling](https://github.com/kyutai-labs/delayed-streams-modeling) | 实时 | 源码 | 延迟是模型参数（0.5s / 2.5s 两种取舍） |
| 18 | [hexgrad/kokoro](https://github.com/hexgrad/kokoro) | 实时 | 源码 | 「流式 API」可能是段级 yield，要实测首音 |
| 19 | [DanielSWolf/rhubarb-lip-sync](https://github.com/DanielSWolf/rhubarb-lip-sync) | 实时 | README | mouthCues 时间线是口型的稳定契约 |
| 20 | [Lumonopolis/lipsync-2d](https://github.com/Lumonopolis/lipsync-2d) | 实时 | README+部分源码 | 浏览器内 50Hz viseme 的候选（未复现） |
| 21 | [modelcontextprotocol/modelcontextprotocol](https://github.com/modelcontextprotocol/modelcontextprotocol) | 宿主 | 源码 | 版本协商是 MUST，能力是开集 |
| 22 | [langgenius/dify-plugin-daemon](https://github.com/langgenius/dify-plugin-daemon) | 宿主 | 源码 | manifest 写死所需权限，加载前求交集 |
| 23 | [n8n-io/n8n](https://github.com/n8n-io/n8n) | 宿主 | 源码 | skippedChecks 让「没跑的检查」成为一等公民 |
| 24 | [AstrBotDevs/AstrBot](https://github.com/AstrBotDevs/AstrBot) | 宿主 | 源码 | SpecifierSet 真拒绝加载；拓扑加载序环内不拖垮环外 |
| 25 | [nonebot/nonebot2](https://github.com/nonebot/nonebot2) | 宿主 | 源码 | 多通道支持是声明 + 注册期静默裁剪 |

### 4.1 人格与虚拟角色（6 项）

#### 01 joonspk-research/generative_agents

- **链接**：https://github.com/joonspk-research/generative_agents （Apache-2.0，22.5k★，最后 push 2024-08-05，已停更）
- **核心机制** `[源码]`：`retrieve.py` 的三因子检索显式加权 `recency*0.5 + relevance*3 + importance*2`（`gw=[0.5,3,2]`，文件里还留着被注释掉的 `[1,1,1]`/`[1,2,1]`）；新近性是**几何衰减按条数**（`recency_decay=0.99`）而非按时间差；反思触发是「累积重要度 150」（`importance_trigger_max`），不是定时；每条反思产物是 `(thought, evidence)` 二元组并带 30 天过期。
- **可借鉴**：Lysmor 的召回必须让 relevance 主导、recency 只做微调，并把权重写进配置而不是硬编码——这条直接决定「她能不能记住三个月前的承诺」。
- **不可照搬**：它的时间是模拟时钟，`recency_decay ** i` 按序号衰减；Lysmor 是真实墙钟 + 用户随时插话，照搬会让「三天没说话但刚提到的事」排到最后。它的反思一次要十几次 LLM 调用，与 CPU-only、成本敏感冲突；记忆是全量常驻的 numpy 数组，与 SQLite FTS 不是一套东西。
- **对 Lysmor 的启示**：现状 `ORDER BY id DESC` 等于把 recency 当唯一排序键，恰好是这份规范实现**最不相信**的那个因子。先改排序（§6 D1），再谈向量召回。

#### 02 a16z-infra/ai-town

- **链接**：https://github.com/a16z-infra/ai-town （MIT，10.9k★，最后 push 2026-12-08，仍在维护）
- **核心机制** `[源码]`：`memory.ts` 先向量粗排 10 倍（`MEMORY_OVERFETCH = 10`）再精排，精排是 relevance/importance/recency **三项归一等权相加**，并显式写了 `if (max === min) return 0` 防 NaN；反思触发是「最近记忆重要度之和 > 500」；反思输出被强制成 `{ insight, statementIds[] }`，落库时转成 `relatedMemoryIds` 外键。
- **可借鉴**：派生记忆（反思/信念）必须能反查到「是哪几条原始记忆支撑的」，且这个外键要在**写入时**生成，不能事后补。
- **不可照搬**：精排依赖 Convex 托管的向量索引，`OVERFETCH=10` 的前提是「有连续相似度可排序」；FTS 是布尔命中，没有相似度可归一，只能抄「等权 + max==min 兜底」不能抄粗排。它的人格只是 `identity` 一个字符串字段、反思不会改人格——Lysmor 要的「人格可变」它帮不上。
- **对 Lysmor 的启示**：把 `evidence: []` 变成写入校验（seed 信念除外），比事后补审计日志便宜一个数量级。

#### 03 pixiv/three-vrm

- **链接**：https://github.com/pixiv/three-vrm （MIT，2365★，默认分支 dev，最后 push 2026-12-15）
- **核心机制** `[源码]`：表情是命名权重表（`VRMExpression.setValue(name, weight)`，weight ∈ [0,1]）；预设 18 个名字把「口型 5 / 眨眼 3 / 情绪 6 / 视线 4」放进**同一个命名空间**；冲突解决是三个受保护集合（`blinkExpressionNames`/`lookAtExpressionNames`/`mouthExpressionNames`）+ 每个表情声明 `overrideBlink/overrideLookAt/overrideMouth`，取值 `none|block|blend`，计算时从 1.0 起减去各自 amount 再 `Math.max(0, ...)`，落在受保护集合里的表情乘上 multiplier；二进制表情在乘法后还要再夹一次（`<1.0` 直接归 0）。
- **可借鉴**：给每个表情预设声明「我压制口型/眨眼/视线到什么程度」，用乘法抑制而不是清写；这正好对应 Lysmor「自定义 PARAM_EXP2..8 + 标准口型/眨眼」的混装形态。
- **不可照搬**：它是 glTF 扩展 `VRMC_vrm` 的运行时（morphTarget/材质色/UV 三种 bind），Lysmor 的形象是 Live2D moc3，bind 层没有对应物，只能搬仲裁语义搬不了实现；它的 6 个情绪是规范固定英文名，Lysmor 是中文离散标签 + 模型私有参数（`exp03_dark`/`exp04_blush`），映射表必须自己维护；为拿 override 语义把形象迁到 three.js 等于换渲染栈。
- **对 Lysmor 的启示**：「参数会不会被盖掉」应该由声明回答，而不是由 600ms 定时器回答。

#### 04 guansss/pixi-live2d-display

- **链接**：https://github.com/guansss/pixi-live2d-display （MIT，1521★，最后 push 2024-08-20，已停更两年；**Lysmor 已 vendored 并在用**）
- **核心机制** `[源码]`：`MotionPriority` 是 4 档枚举 `NONE=0/IDLE=1/NORMAL=2/FORCE=3`；仲裁两阶段——`reserve()` 在加载期就占位（拒绝条件逐条可查：非 FORCE 时 `priority <= currentPriority` 或 `<= reservePriority` 直接拒），`start()` 才真正播；`shouldOverrideExpression()` = `!preserveExpressionOnMotion && currentPriority > IDLE`，即只有 NORMAL/FORCE 才覆盖表情，播完 `restoreExpression()`；`FocusController` 的视线是带 `MAX_SPEED`/加速度上限的插值，不是赋值。
- **可借鉴**：两处都以最小改动落地——视线改走 `model.internalModel.focusController.focus(x,y)`（现在 `client.js` 直接写 `ParamAngleX = x*30`，是阶跃）；动作优先级显式映射到库枚举。
- **不可照搬**：它是停更两年的 vendored 依赖，正确姿势是调用公开入口而不是复制 `MotionState` 的 if 树；它的 `autoInteract` 面向鼠标跟随，会和现有 `look` op 抢同一组参数；它的优先级是**进程内状态机**，而 Lysmor 的动作经 outbox 下发，队列先后与状态机当前态是两份真相，必须选一处裁决。
- **对 Lysmor 的启示**：这是一个「已经在用却绕开了它三个机制」的典型案例——最该抄的项目往往不是新项目，而是自己依赖里的既有能力。

#### 05 sotopia-lab/sotopia

- **链接**：https://github.com/sotopia-lab/sotopia （MIT，353★，ICLR 2024；常见旧地址 `cmu-lti/sotopia` 已 404）
- **核心机制** `[源码]`：人格是强类型 schema，`public_info` 与 `secret` 是**并列独立字段**（结构化区分「知道但不说」）；关系是 6 值枚举 `stranger/know_by_name/acquaintance/friend/romantic_relationship/family_member`；评测 7 维且**量纲各不相同**（`believability` 0..10、`relationship` -5..5、`secret` -10..0），由三个不同的 pydantic validator 强制；`believability` 的 description 要求先分析 `<naturalness>` 再分析 `<consistency>`。
- **可借鉴**：一致性评测必须把「像人」和「在角色内」分开报；私密信息泄露要单独作为红线，**不能和自然度混进同一个平均分**（方向相反的量纲混算会把泄密和不够自然等价）。
- **不可照搬**：Redis 后端（`redis_om.JsonModel`）；离线批量评测假设有 episode 边界，Lysmor 是 7×24 单会话；它假设两个 agent 对等可评分，而「给用户打分」是产品事故；`financial_and_material_benefits`/`social_rules` 在家人关系语境下几乎恒为满分，照搬会得到一堆噪声维度。
- **对 Lysmor 的启示**：只抄 1 个维度拆分 + 1 个字段（`disclosure: public|private`），其余全部不要。

#### 06 Eas00000n/persona-loop

- **链接**：https://github.com/Eas00000n/persona-loop （MIT，188★，创建于 2026-12-06——**10 天大的仓库，结论权重必须打折**）
- **核心机制** `[源码-文档]`：方法论而非库：draft → 200+ 条采样 → 逐条 lint/review → 诊断 → 打补丁，直到 gate 通过；gate 数值写死（≥90% 像人、≤3% fail、≥97% 在角色内、≤10% flat、无私密泄露）；**明确声明统计分辨率**（约 200 条样本 95% 区间 ±5 点，分不清 89% 与 91%）；约 1/5 场景标 `sealed` 永不进调参轮；鲁布里克把「像人吗」与「在角色内吗」拆成两问，`flat` 单独计数。
- **可借鉴**：把「人设有没有变坏」变成有分辨率上限的测量——双指标、密封集、区间而非点估计、连续两轮达标才算通过。
- **不可照搬**：它是给 agent 读的 skill 文档，不是可 import 的库，没有确定性入口/超时/退出码；一轮数百次 LLM 调用，与 CPU-only 成本模型相反；它的阈值来自**一个角色 20 多轮迭代**的经验，不是跨角色验证过的参数；如果照抄阈值就是把别人的经验当定理。
- **对 Lysmor 的启示**：先只做「4 条离线断言 + 私密泄露规则断言」，把 sealed 集与区间报告留到有人工预算时；不要为了「有评测」引入 LLM 评审模型。

### 4.2 记忆与上下文工程（6 项）

#### 07 topoteretes/cognee

- **链接**：https://github.com/topoteretes/cognee
- **核心机制** `[源码]`：`review_conflicts_pipeline` 的 `ConflictReviewResult.failed_entity_ids` 注释明确「stamps them so that the next run reviews them again」，`skipped_entity_ids` 收集「单次调用太大而跳过」的实体；`apply_feedback_weights_pipeline` 的 docstring 写明「marks each QA as applied in memify metadata **only on full success**」；删除走 `try_delete_data_by_graph_provenance`，返回被硬删的 node/edge 身份（用于派生缓存失效）。
- **可借鉴**：复核/派生任务要有「失败清单 + 只重跑失败项」的骨架，而不是每夜全量重扫；「仅全成功才记 applied」是防重复计费/重复写入的关键。
- **不可照搬**：删除依赖图存储的 provenance 标记（先判断 `supports_graph_provenance_delete()`），Lysmor 只有 SQLite documents；冲突复核与反馈权重建立在 memify 管道 + 每实体一次 LLM 调用上，25 条记忆规模下为它引入 Kuzu/Neo4j 零收益。
- **对 Lysmor 的启示**：先有队列，再谈冲突检测；不要在事务里塞 LLM。

#### 08 basicmachines-co/basic-memory

- **链接**：https://github.com/basicmachines-co/basic-memory
- **核心机制** `[源码]`：`memory_time_index` 投影表（`time_kind`/`range_axis`/`lower_value`/`upper_value`/`lower_inclusive`/`upper_inclusive`/`source_text`/`assertion_metadata`），`CheckConstraint` 限定 `range_axis IN ('date','instant')`，边界存定宽文本（理由：SQLAlchemy 的 SQLite DateTime 会静默丢 offset）；`TimeKind` 只有 `EFFECTIVE/VALID/OCCURRED/DUE/MENTIONED`，`recorded` **故意缺席**（记录时间由索引生成）；写入用代际栅栏 `replace_assertions_for_generation`，代际不匹配时返回 `generation_is_current=False` 且「leave every existing row untouched」。
- **可借鉴**：任何第二事实源（投影/向量/缓存）都必须有代际栅栏，`generation = 正文哈希`，不匹配就整批不写；`source_text` 保留原话，用于回答「你为什么记得这个」。
- **不可照搬**：它的事实源是 Markdown 文件、索引可整库重建；Lysmor 的事实源就是 SQLite，投影天然有第二事实源风险。它要求作者手写限定符语法（聊天记忆没有作者），`EFFECTIVE/VALID/OCCURRED/DUE` 四类语义对伴侣对话过重。
- **对 Lysmor 的启示**：现在不要建投影表；一旦要建，先有代际栅栏再建表，且只做 `mentioned` 一类。

#### 09 asg017/sqlite-vec

- **链接**：https://github.com/asg017/sqlite-vec （README 自述 pre-v1，会有 breaking changes）
- **核心机制** `[仓库文档]`：`vec0` 虚表 `create virtual table ... using vec0(doc_id integer primary key, embedding float[768], label text, +contents text)`；metadata 列 ≤16、partition key ≤4、auxiliary（`+`）≤16；KNN 形态 `WHERE embedding MATCH :q AND k = 10`；metadata 的 WHERE 只支持 6 种比较符，partition key 只吃 `=`；`distance_metric=cosine` 可列级覆盖；文档警告 partition key 值最好有上百条向量，否则 over-sharding 更慢。
- **可借鉴**：如果将来上向量，形态是「独立文件 + 可重建 + 主库只读」，不要让插件去写主库。
- **不可照搬**：25 条记忆上向量收益接近零，真正成本在 embedding（CPU 慢、云 API 花钱）；Windows 需随包分发匹配架构 DLL；本机插件是 `new DatabaseSync(file,{readOnly:true})`，不加载扩展——引入它意味着改变「插件只读」这条安全属性。
- **对 Lysmor 的启示**：触发条件是「记忆 >500 条且 FTS 召回明显不够」，且要做成鱼脑侧的独立库，绝不让插件侧建索引。

#### 10 supermemoryai/supermemory

- **链接**：https://github.com/supermemoryai/supermemory
- **核心机制** `[源码]`：`MemoryEntry` 带 `version`/`parentMemoryId`/`rootMemoryId`/`isLatest`/`isForgotten`/`forgetAfter`/`forgetReason`/`relation(updates|extends|derives)`；版本链 `VersionChainIndex` 沿 parent 回溯到 root 再向前，源码注释写明「chains are linear (each memory has one parent)」，分叉时「only the first branch is included」；遗忘是两步确认：`forgetMemory` 只有 `text === content` 精确匹配才直接删，否则返回 5 个候选（带 similarity）并要求「call again with the ids」。
- **可借鉴**：最小版本链元数据（`parent_doc_id`/`version`/`is_latest`）+ 软遗忘状态 + 确认式删除。
- **不可照搬**：它是云 API + 自托管应用，图接口分页依赖服务端；版本链把「线性单亲」写死，Lysmor 的承诺类记忆经常分叉（同一件事的多个并行版本），照搬会把分叉折叠丢掉。
- **对 Lysmor 的启示**：先加 `is_latest`/`supersedes` 两个字段就够；不要先做完整版本树；物理删除单独审批。

#### 11 NevaMind-AI/memU

- **链接**：https://github.com/NevaMind-AI/memU
- **核心机制** `[仓库文档]`：ADR 0004（Accepted）描述 scan/manifest/diff 差量同步 + cascade-delete；ADR 0024（**Proposed**）提出「提交空 body = 清空」：移除旧 segment、**保留 DB 记录与 metadata**、删本地镜像，并写明「Database identity retention is not body history retention」「adds no recovery guarantee」；ADR 0025（**Proposed / implemented for review**）要求空 body 时 frontmatter 恰好一个 `empty: true`，其余形态在调用后端前拒绝，成功后原子移除该字段，失败保留文件与 pending run 供重试。
- **可借鉴**：删除必须「先证明这是有意清空」，不能把空值/缺失当删除信号；这条可以直接写进鱼脑删除 API 的契约。
- **不可照搬**：0024/0025 是提案，不能当线上行为；它有本地 Markdown 镜像 + 云端 commit 协议，而 Lysmor 插件对记忆库只读、没有 commit 通道；差量同步假设「目录是事实源」，Lysmor 是「SQLite 是事实源」。
- **对 Lysmor 的启示**：`DELETE FROM documents` 现在会让 `memory_ledger --verify` 判丢条并退出 1——这不是理论风险，是删除语义缺失的直接后果（§6 D6）。

#### 12 langchain-ai/langmem

- **链接**：https://github.com/langchain-ai/langmem
- **核心机制** `[源码]`（仅 `short_term/summarization.py`）：`summarize_messages(..., max_summary_tokens=256, ...)`，若 `max_summary_tokens >= max_tokens` 直接 `raise ValueError`；`RunningSummary(summary, summarized_message_ids, last_summarized_message_id)` 只处理「未被总结过」的消息，已有摘要走增量扩展。
- **可借鉴**：摘要必须记 `covered_ids`，只把新条目并入，避免重复总结同一批；否则每次摘要都要重读全部原文。
- **不可照搬**：它依赖 LangGraph 消息 id 做簿记；Lysmor 的对话压缩发生在 DSH 宿主层，插件只控制注入片段，自建对话摘要会与宿主 compaction 打架。长期记忆管理在 main 分支未找到实现 `[未核实]`。
- **对 Lysmor 的启示**：如果做摘要，只做「记忆摘要」（对 documents 滚动归纳），不做「对话摘要」。

### 4.3 实时语音 / 视频交互（8 项）

> 本组全部**未做真机听感/延迟实测**，所有数字按「项目 README 声称」处理，不当作 Lysmor 的预算依据。

#### 13 pipecat-ai/smart-turn

- **链接**：https://github.com/pipecat-ai/smart-turn
- **核心机制** `[源码]`：不是 VAD，是音频原生 turn-completion 分类器——输入 16kHz 单声道 PCM 的**最后最多 8 秒**，`WhisperFeatureExtractor(chunk_length=8)` 提特征，ONNX 输出 sigmoid 概率，`> 0.5` 判 complete；设计上是「轻量 VAD 先检测静音，再对整段 turn 跑分类器」，若推理完成前又检测到新语音，要用**整段 turn（含新音频）重跑**而不是只跑增量。README 声称 23 种语言（含中文）、CPU int8 约 8MB。
- **可借鉴**：把端点拆成「廉价 VAD 产候选静音」+「分类器判断是否真的说完」两层，并保留 `turn_probability` 进日志。
- **不可照搬**：它只回答「这段音频说完没有」，不判断「是否该打断」「是否只是嗯一声」；需要缓存当前 turn 最多 8 秒音频；README 的 10ms/CPU 是声称，未在本机复现；README 标题写 v3.2 而 `inference.py` 加载的是 `smart-turn-v3.1.onnx`——模型资产会漂移，必须 pin 版本与校验和。
- **对 Lysmor 的启示**：先建 `EndpointDecision {vad_silence_ms, turn_probability, action}` 这个结构，再决定要不要装模型；没有模型时用「候选静音 + 最短语音时长 + backchannel 词表」降级。

#### 14 snakers4/silero-vad

- **链接**：https://github.com/snakers4/silero-vad
- **核心机制** `[源码]`：流式 `VADIterator` 默认 `threshold=0.5`、`min_silence_duration_ms=100`、`speech_pad_ms=30`，`neg_threshold = max(threshold-0.15, 0.01)` 实现**双阈值滞回**（防抖）；只支持 8k/16k；离线 `get_speech_timestamps` 另有一套默认值（`min_speech_duration_ms=250`）。README 声称 30ms+ 音频块单线程 <1ms。
- **可借鉴**：把 VAD 当「常开门」，`speech_pad` 保起音、滞回防抖；`vad_silence_ms` 只作可观测指标与候选，不作 endpoint。
- **不可照搬**：VAD 无语义，100ms 静音对中文停顿过于激进；它不处理 AEC——若她的 TTS 从外放漏回麦克风，VAD 会把「她自己的声音」当用户语音；它不做 backchannel/打断意图分类。
- **对 Lysmor 的启示**：外放场景必须在播放期门控 VAD，并且「最小语音时长/部分词」是 barge-in 的必要条件，不能只看能量。

#### 15 vocodedev/vocode-core

- **链接**：https://github.com/vocodedev/vocode-core （最后 push 2024-11-15，已停更）
- **核心机制** `[源码]`：`AgentConfig.interrupt_sensitivity` 分 low（默认）/high；low 档在 bot 说话时先看词数——`num_words <= 3` 直接当 backchannel 忽略，超过 3 词才去匹配 `BACKCHANNEL_PATTERNS`；`RateLimitInterruptionsOutputDevice` 保证上一块播完才发下一块，块状态含 `ChunkState.INTERRUPTED`；默认 `TEXT_TO_SPEECH_CHUNK_SIZE_SECONDS = 0.1`；端点默认 `vad_threshold_ms=500`、`utterance_cutoff_ms=1000`。
- **可借鉴**：打断要分档（忽略 / 停播听 / 立即停），并且 `≤N 词当 backchannel` 是个便宜有效的启发式；播放层必须暴露 `played_ms` 与 `chunk_ms`，否则打断延迟无法评估。
- **不可照搬**：已停更；端点参数绑 Deepgram；low 档「≤3 词一律忽略」的代码顺序意味着连 `stop` 这种短词也可能被吞（由代码路径推断，未实跑）；它只做「停/忽略」的框架事件，**不保存已生成未播放的文本**。
- **对 Lysmor 的启示**：`stop` 词表必须绕开「≤N 词」规则——这是产品级差异，不是参数问题。

#### 16 TEN-framework/ten-framework

- **链接**：https://github.com/TEN-framework/ten-framework （原 TEN-Agent 重定向到此）
- **核心机制** `[源码]`：`ten_vad_python/config.py` 默认 `prefix_padding_ms=120`/`silence_duration_ms=1000`/`vad_threshold=0.5`/`hop_size_ms=16`，状态机只有 `IDLE/SPEAKING`；`ten_turn_detection` 是独立的**文本语义**判定：把 ASR 文本发到 OpenAI 兼容端点，返回 `unfinished|finished|wait`，`timeout=5.0` 且超时默认 `Unfinished`；实时示例的打断来自 MLLM server 的 `DATA_MLLM_OUT_INTERRUPTED`，`_interrupt()` 只向 RTC 发 `flush`。
- **可借鉴**：把 `vad` / `turn` / `interrupt` 三种事件显式分开；`wait` 作为独立判定（「还没说完但先等等」）比二元 finished/unfinished 更贴近真实对话。
- **不可照搬**：完整运行时 + Agora RTC，依赖面远超单机；VAD 默认 1s 静音当端点太慢；turn detection 是每轮一次 HTTP + 5s 超时，实时对话不可接受；最关键的——它的打断只 flush RTC，而 DSH 宿主会话没有对应的服务端 cancel，照搬会留下「用户没听到的文本」。
- **对 Lysmor 的启示**：`interrupt` 必须同时做两件事（播放器 flush + 宿主 turn 标记/取消或落盘），不能用「RTC flush」代替「大脑停转」。

#### 17 kyutai-labs/delayed-streams-modeling

- **链接**：https://github.com/kyutai-labs/delayed-streams-modeling
- **核心机制** `[源码]`：STT 用 Delayed Streams Modeling——`stt-1b-en_fr` 约 1B、**0.5s 延迟**、带 semantic VAD；`stt-2.6b-en` 约 2.6B、**2.5s 延迟**；支持分块流式与词级时间戳；TTS 侧 `tts_pytorch_streaming.py` 才是真流式（`mimi.streaming(1)` + `blocksize=1920` 边解码边播），非 streaming 版会等全部文本到齐。
- **可借鉴**：把「延迟」当显式模型参数（0.5s vs 2.5s 是两种取舍），Lysmor 也应有 `turn_wait_budget_ms` 并分别测「误切率 / 等待时间」。
- **不可照搬**：1B/2.6B 模型 + H100/L40S，与单机 CPU-only 不匹配；STT 只有 en/fr 或 en，没有中文；TTS 模型也是 `en_fr`；0.5s 对中文自然对话仍偏高，不能当「低延迟上限」。
- **对 Lysmor 的启示**：不要把「上 WebRTC / 换模型」当低延迟主解——先把预算拆段打点（VAD 候选 + turn 判定 + ASR + LLM 首 token + TTS 首音 + 播放缓冲）。

#### 18 hexgrad/kokoro

- **链接**：https://github.com/hexgrad/kokoro
- **核心机制** `[源码]`：Kokoro-82M，`KPipeline(lang_code='z')` 覆盖普通话；但 `__call__` 的 generator 是**按文本段**——先按 `split_pattern`（默认 `\n+`）切段，非英文还按约 400 字切块，每块整段推理后才 `yield`；issue #287「已实现流式推理，要不要 PR」在抓取时仍 open，主仓未合入。
- **可借鉴**：82M 体积适合做 MiMo 不可用时的 CPU 本地 fallback；把 `split_pattern` 改成中文句末标点，按短句合成、第一段完成即播。
- **不可照搬**：段级 yield 不是真流式，第一段过长时首音仍要等；中文音质/情感未在本机验证；主仓没有官方流式承诺；它不解决 turn-taking/打断/AEC。
- **对 Lysmor 的启示**：「API 叫 streaming」不等于「首音先到」——必须实测 `first_audio_ms`，并把「流式」这个词从对外描述里删掉，除非首音确实在整句合成前到达。

#### 19 DanielSWolf/rhubarb-lip-sync

- **链接**：https://github.com/DanielSWolf/rhubarb-lip-sync
- **核心机制** `[README]`：离线 CLI，分析录音文件输出「什么时间显示哪个嘴型」——6 基础嘴型 A–F + 3 扩展 G/H/X（`--extendedShapes` 默认 GHX），JSON 为 `{metadata, mouthCues:[{start,end,value}]}`，`--datFrameRate` 默认 24；识别器 `pocketSphinx`（仅英文）/`phonetic`（语言无关但更不精确）。
- **可借鉴**：`mouthCues` 这种「(start,end,value) 时间线」是口型的稳定契约，可以同时被离线生成与实时驱动复用。
- **不可照搬**：面向已有录音的离线处理，需要完整音频；CLI 启动与分析延迟高；中文只能用 `phonetic`，精度下降；不提供 Live2D 参数映射、无流式 API。
- **对 Lysmor 的启示**：口型分两条路——离线/缓存音频预生成 cue，实时流用轻量幅度驱动；两条路共用同一个 `MouthCueProvider` 接口。

#### 20 Lumonopolis/lipsync-2d

- **链接**：https://github.com/Lumonopolis/lipsync-2d （创建于 2026-11-24，抓取时 0 star）
- **核心机制** `[README+部分源码]`：实时多语言 2D viseme 预测，README 声称 6.55MB FP16 ONNX、7 种语言（含普通话）、浏览器 WASM 11–16× real-time、40ms lookahead、约 1.5ms/帧；代码侧 `OUTPUT_HZ = 50`（20ms 一帧）、`RHUBARB_SHAPES`、15 个 Oculus visemes、`StreamingMelExtractor`、导出器可写 `ParamMouthOpenY`/`ParamMouthForm`。
- **可借鉴**：如果它的 Live2D 参数映射在真实模型上成立，这比「音量驱动嘴」更接近音素级口型，且无需云。
- **不可照搬**：仓库 2 天大、benchmark 全自报、HF 权重未下载、未在目标机复现；40ms lookahead 会加到口型链路；`ParamMouthOpenY/Form` 是通用参数名，不等于她的模型已校准；0 star 意味着维护风险。
- **对 Lysmor 的启示**：作为**实验适配器**（worker 内跑、不阻塞 TTS），默认不启用；只有 A/B 证明「口型滞后 <1 帧、静音误开可接受」才在设置里开放。

### 4.4 插件宿主与集成（5 项）

#### 21 modelcontextprotocol/modelcontextprotocol

- **链接**：https://github.com/modelcontextprotocol/modelcontextprotocol
- **核心机制** `[源码+规范]`：`schema/2025-11-25/schema.ts` 第 12 行 `LATEST_PROTOCOL_VERSION = "2025-11-25"`；`schema/` 下有 6 个版本目录 + `draft`；能力是开集（`ClientCapabilities.experimental?: {[key:string]: object}`）；协商是 MUST 级——客户端发它支持的版本，服务端支持则回同版本，否则回它支持的另一个版本，客户端不支持 SHOULD 断开；HTTP 传输后续请求必须带 `MCP-Protocol-Version` 头；工具描述里的 annotations 视为不可信。
- **可借鉴**：版本门禁放在**进程边界**（插件 ↔ 鱼脑），而不是包依赖；不匹配时把面标 `degraded: version-mismatch` 并降为只读。
- **不可照搬**：MCP 是跨厂商可独立升级的线协议，所以必须付协商开销；Lysmor 两端同仓同机同发布，完整协商接近纯开销；MCP 两年出 6 个版本目录，单人项目跟不起。
- **对 Lysmor 的启示**：`package.json` 的 `engines` 在 npm 里只是文档级（甚至没有），真正会被执行的版本检查必须由我们自己在 `/api/health` 里做。

#### 22 langgenius/dify-plugin-daemon

- **链接**：https://github.com/langgenius/dify-plugin-daemon
- **核心机制** `[源码]`：`plugin_declaration.go` 第 27 行 `PluginPermissionRequirement`（Tool/Model/Node/Endpoint/App/Storage 六个指针 + `validate:"omitempty"`），配套 8 个 `AllowInvokeX()` 判定；`PluginResourceRequirement.Memory int64` 注释 `// Memory in bytes` 且 `validate:"required"`；隔离在进程级（`exec.Command(python, "-m", entrypoint)` + stdin/stdout 管道）；分发有 RSA 签名校验（未给公钥时用内置公钥）。
- **可借鉴**：把「她需要什么」写成显式权限块，在**加载时**求交集，缺什么就少注册什么工具，而不是调用时 500。
- **不可照搬**：子进程 + 内存限额 + 签名，是因为它面向多租户与第三方市场、要跑不可信代码；Lysmor 单机单用户、插件与鱼脑同仓同作者，拆子进程只会把同一个 `data/` 变成两个写者（SQLite WAL + outbox 游标都假设单写者）；签名没有第二签名者，零落点。
- **对 Lysmor 的启示**：学「声明式权限 + 加载时拒绝」，不学「沙箱执行」；Lysmor 的信任边界不在代码，在 `data/`。

#### 23 n8n-io/n8n

- **链接**：https://github.com/n8n-io/n8n
- **核心机制** `[源码]`：`scan-community-package/src/scanner.ts` 定义 `CHECKS = {PROVENANCE, SOURCE_REPOSITORY, ESLINT}`、`EXIT_CODES = {0 成功, 1 内部错误, 2 扫描失败}`，并用 `incomplete?: boolean` 区分「没查完」与「查了不过」；`skippedChecks` 的语义是「没有运行的检查，所以 pass 不覆盖它们」；ESLint warnings 有注释明确「never fail a scan」。
- **可借鉴**：自检输出三态 `{status, findings[], warnings[], skippedChecks[]}`，并把「没跑的检查」当一等公民——**关面必须留结构化记录**，否则等于静默降级。
- **不可照搬**：provenance/attestation 依赖 npm registry + Sigstore + CI OIDC 身份链，Lysmor 是本地 zip 安装，没有验证者；它的 ESLint 规则绑定自己的 Node 描述符结构，没有复用面。
- **对 Lysmor 的启示**：`probeServices` 失败现在只留 error 字符串，用户无法区分「她坏了」和「她没启动」——这正是 `skippedChecks` 要解决的问题。

#### 24 AstrBotDevs/AstrBot

- **链接**：https://github.com/AstrBotDevs/AstrBot
- **核心机制** `[源码]`：`star_manager.py` 第 1026 行 `if not specifier.contains(current_version, prereleases=True)` 真的**拒绝加载**插件（PEP 440 区间）；插件依赖用 `author/name` 双段 ID + `SpecifierSet`；加载顺序用 `TopologicalSorter`，捕获 `CycleError` 后注释「Nodes independent of a cycle can still be initialized」——环内节点不拖垮环外；依赖安装失败 `raise`（fail-closed）；重载靠 `_purge_modules` 清 `sys.modules`。
- **可借鉴**：面与面之间的依赖做拓扑启动，环内失败只跳过环内；这比「一处 throw 全插件不加载」稳健得多。
- **不可照搬**：热重载靠 Python `sys.modules` 清理 + 进程内 pip 安装，Node/DSH 插件没有等价语义，已加载的 client bundle 也无法原地替换；往用户机器跑 pip 会凭空多一个故障面。
- **对 Lysmor 的启示**：判断标准是「一个面初始化失败，是否只影响它依赖链上的下游」；现在 `index.js` 是顺序注册，不满足这条。

#### 25 nonebot/nonebot2

- **链接**：https://github.com/nonebot/nonebot2
- **核心机制** `[源码]`：加载走 import hook（`PluginFinder(MetaPathFinder)`，`_new_plugin`/`_revert_plugin` 配对）；`PluginMetadata` 有 `supported_adapters: set[str] | None`（`None` = 支持全部适配器）；`get_supported_adapters()` 用 `contextlib.suppress(ModuleNotFoundError, AttributeError)` 逐个解析，未安装的适配器**静默不进集合**——注册期裁剪，不是调用期报错。
- **可借鉴**：通道支持写成声明 + 注册期裁剪；同一份大脑在不同通道的差异只体现在**出站能力**，不体现在生成逻辑。
- **不可照搬**：它的插件粒度是「一个 Python 模块 = 一个插件」，生命周期靠 import hook；DSH 插件是 cordis 服务，生命周期由 `ctx.plugin()`/effect scope 管，client 侧编译期打包——照搬 import hook 会与 dispose 语义冲突。
- **对 Lysmor 的启示**：现在只有一个 web 通道，这条是 P2；但「绝不在调用期判断通道」这条现在就该写进契约。

## 5. 跨项目结论（每条都给反证条件）

> 与初稿相比，C1 与 C9 在对抗性审查后被改写（原表述把「v2 没写对」和「实现没做到」混为一谈，且 C9 被本机证据推翻）。修订见 §8 的 A2-01 / A2-03。

**C1｜召回的关键分歧不是「权重给谁」，而是「乘性衰减还是线性加权」。** v2 §3.2.4 写的是线性 `0.5×相关 + 0.3×重要度 + 0.2×exp(-ageDays/30)`（半衰期约 20.8 天）；鱼脑实现是乘性 `原始分 × 0.995^小时 × (0.5+importance)`（半衰期约 5.8 天）。两者对「90 天前的承诺」给出相差三个数量级的分数。generative_agents 的 `gw=[0.5,3,2]`（`[源码]`）只能证明「规范实现让 relevance 主导」，不能直接推出 Lysmor 该用哪个公式——结论必须来自「我们要她记住多久」这个产品判断。**反证条件**：若实测证明乘性衰减在真实对话里召回质量更好，本条改为「保留乘性、但把半衰期调回 30 天」。

**C2｜表情/动作冲突只能靠「声明式优先级 + 受保护集合」，时序重刷在有并发源时必然退化。** VRM 的 override 三态 × 乘法抑制、pixi 的 4 档优先级 + `currentPriority > IDLE` 才覆盖表情（均 `[源码]`）是同构答案；Lysmor 视频页是 600ms 清写 + 全局锁，且这批参数会被库每帧 `loadParameters()` 覆盖，所以真正可用的钩子是 `beforeModelUpdate`（插件面板已在用，视频页没有）。**反证条件**：若录到四源并发时 `ParamMouthOpenY` 波形仍平滑无回零，本条被推翻。

**C3｜一致性评测的可信度上限由密封集决定，不由维度数量决定。** sotopia 有 7 维但无量纲一致的 holdout 声明，persona-loop 只有 2 个问题却明确 1/5 sealed + ±5 分辨率（`[源码]/[源码-文档]`）。**反证条件**：若 sotopia 7 维在无 holdout 下能稳定区分 2 个点的版本差异，本条被推翻。**推论**：Lysmor 现在「人设稳定」无法被测量。

**C4｜可审计的人格，最小结构是「值 + 证据外键」，且必须写入时同源落盘。** generative_agents 落 `(thought, evidence)`；ai-town 落 `relatedMemoryIds`；sotopia 用 `public_info`/`secret` 分公开面（均 `[源码]`）。**附加证据**：`persona_guard.py:186` 已经假设 `evidence[0].mem_id` 的存在——说明这个形状在本仓库已被别处使用，只是写入侧从未生产。**反证条件**：若存在能事后准确补出 provenance 的系统（不重跑模型猜），本条被推翻。

**C5｜删除在这类系统里普遍是软状态或显式确认；而且「备份里仍有副本」会让「我忘了」变成一句谎话。** supermemory 有 `isForgotten`/`forgetAfter`、memU 空 body 保留 DB 身份（`[源码]/[仓库文档·Proposed]`）。A1 审查补上了外部项目都没写的一层：软删 + 全库备份 + 账本留哈希，三者合起来等于「她声称忘了，但随时能想起来」。**反证条件**：若产品明确告知「备份保留 N 天，之后才真正删除」并实现到期物理清理，本条不构成问题。

**C6｜单机 SQLite 防重放靠代际栅栏或已应用标记，不靠重试次数。** basic-memory `generation_is_current`、cognee「only on full success」、langmem `summarized_message_ids`（均 `[源码]`）。**反证条件**：若 `INSERT OR REPLACE` + 幂等键在并发/重放下足够正确，本条不成立。

**C7｜barge-in 的行业共同盲区是「已生成未播放的文本」。** Vocode 标 `INTERRUPTED`、TEN 只 flush RTC，两处都没有 `text[played_chars:]`（均 `[源码]`）。**反证条件**：若上游 LLM/TTS 支持服务端 cancel 并在 transcript 记录已播边界，问题可解；25 个项目里没有 DSH 侧的这个契约。

**C8｜隔离强度应与代码来源的不可信度成正比，而不是与项目规模成正比。** Dify 面向第三方市场才付子进程 + RSA 签名；n8n 社区节点在宿主进程内跑，只做发布前扫描（均 `[源码]`）。**反证条件**：若 n8n 出现过被社区节点攻破的实例，本条不成立。

**C9（修订）｜「版本门禁在 Node 生态只是文档」只在裸 npm 成立；在宿主内不成立。** 初稿依据「Lysmor 的 package.json 没有 engines 字段」推出「Node 的 engines 只是文档」，被本机证据推翻：DSH 宿主会读取 `engines.dsh` 并在不匹配时拒绝（`app-boot/plugin-compatibility.ts:55-61`，v2 V10 已记录）。真正的缺口是**我们没写** `engines.dsh`。**反证条件**：若 DSH 停止校验 `engines.dsh`，本条回到「只是文档」。**推论**：`protocolVersion` 握手的价值只在插件↔鱼脑这条宿主管不到的边界上。

**C10｜25 个项目没有一个能给「一个身体、一个声音」提供参照。** 没有项目把「谁能生成角色的话」做成可执行门禁；最接近的只是 NoneBot 的 `supported_adapters` 裁剪（`[源码]`）。**反证条件**：若出现一个多通道角色系统用可执行契约保证「只有主会话能生成台词」，本条被推翻。

**C11｜任何派生索引必须与事实源同事务或可重建，否则「记住」会静默降级为「记不住」——这不是外部经验，是第一性原理。** B4 是实例：`documents` 25 行而 FTS 只有 15 行，最新 10 条从未进索引，鱼脑的「召回」对最近发生的事天然失明；而 UI 上「她忘了」与「索引坏了」长得一模一样。**反证条件**：若存在一种索引策略能容忍任意落后而不影响召回质量，本条不成立。

**C12｜「流式」必须由首音实测定义，不能由 API 形状定义。** Kokoro 的 `KPipeline.__call__` 返回 generator 却是按文本段整段 yield（`[源码]`），主仓的流式 PR 仍未合入；Lysmor 的 `first_audio_ms` 全仓零打点（`[实测]`）。**反证条件**：若 `first_audio_ms` 实测证明首音在整句合成前到达，可以宣称流式。

## 6. 设计增量 D1–D17（经对抗性审查修订）

> 格式：问题（现状证据）→ 外部依据/第一性原理 → 改法（落到文件/字段）→ 代价 → 验收 → 被放弃的替代。P0 = 正确性；P1 = 体验与观测；P2 = 演化。与初稿不同的条目在标题后标「修订」。

### P0 · 正确性（6 条）

#### D1 记忆召回：衰减公式与 v2 对齐，重要承诺不因老旧被裁（修订）

- **问题**：B3——鱼脑 `memory_recall.py:249-300` 是乘性 `score = 原始分 × 0.995^age_hours × (0.5+importance)`，半衰期 ≈138 小时（5.8 天）；90 天前记忆的因子约 `0.995^2160 ≈ 1.8e-5`。而 v2 §3.2.4 写的是线性 `score = 0.5×相关 + 0.3×重要度 + 0.2×exp(-ageDays/30)`。两者不是「谁权重高」的争论，是**实现与定稿公式不一致**，且实现那版在数学上排除了任何几周前的记忆。
- **外部依据**：C1；generative_agents `gw=[0.5,3,2]`（relevance 主导）`[源码]`；ai-town 的归一化防 NaN（`max===min → 0`）`[源码]`。初稿误把「插件 `ORDER BY id DESC`」当主缺陷——实际插件只做「最近 N 条摘要」，语义召回在鱼脑（v2 §3.2.4 已分工），该指控对象错误，已在 §8 记录并从 D1 移除。
- **改法**：在鱼脑 `_apply_recency_importance` 中把衰减与合并方式改为与 v2 一致：`score = w_rel*rel + w_imp*importance + w_rec*exp(-ageDays/30)`，权重入配置（默认 0.5 / 0.3 / 0.2）；保留反刍防护；乘性公式退为 `legacy` 选项以便 A/B。**重要承诺保底分两阶段**（A1-02：`tier` 在生产里 25 条全是 M2，没有 M1 生产者，不能直接按 tier 保底）：阶段 1 用现有可识别条件——`importance ≥ 0.8` 或 `metadata.pinned === true`——在召回与注入裁剪时至少保留 1 条不被裁；阶段 2 再给「承诺/边界」补写入器（`tier` 写 `M1` 由鱼脑负责）。
- **代价**：改一个函数 + 一个配置项；阶段 1 不改表结构，也不新增写入方。
- **验收**：夹具 12 条（超过插件 `LIMIT 8`，避免像初稿 8 条那样测不出截断）：1 条 90 天前 `importance=0.9` 的承诺 + 11 条当天 `importance=0.2` 的碎记忆，断言前者进入召回前 2 且出现在注入里（现状必红）；变异测试：把 `w_imp=w_rel=0, w_rec=1` 断言同一测试变红；另断言 `exp(-ageDays/30)` 在 90 天处 > 0.04（公式回归测试）。
- **被放弃的替代**：在插件侧重排（违反 v2 分工）；直接引入 M1 保底（无生产者）；把半衰期改成 30 天但仍乘性（乘性时 importance 权重最大只有 1.5，救不回老旧记忆）。

#### D2 记忆索引一致性与状态过滤：先收敛写者，再谈检查（修订 2，P0）

- **问题**：B4——`documents` 25 行而 `livingmemory_memories_fts` 只有 rowid 1–15，且**生产代码 0 处写 FTS**（唯一写入在 `tests/test_recall_recency.py:46`），无触发器（`[实测]`）。`documents` 有 4 个生产写入点（`memory_consolidate.py:102`、`standalone_webchat.py:1179`、`memory_correct.py:85`、`persona_guard.py:258`）——所以这不是「某次漏写」，而是**索引从来没有维护者**（A3-01）。B5——`memory.js:63/97` 不过滤 `status`；3 条 `duplicate`（id 1/3/4）在 FTS 里而最新 10 条 active（id 16–25）不在，索引正好覆盖了最旧的一批。
- **第一性原理 / 外部依据**：C11（派生索引必须同事务或可重建）；basic-memory 代际栅栏 `[源码]`；cognee only-on-full-success `[源码]`。
- **改法**：① **把 `documents` 的所有写入（含 INSERT 与 UPDATE）收敛到一个唯一写入函数**，FTS 同步放进同一事务（触发器只是可选实现手段，契约仍是「唯一写入函数」，因为 UPDATE 会改 `status`/`importance`，索引必须跟着变——实测有 8 处生产 `UPDATE documents`，其中 `persona_guard.py:97/122/149/244`、`memory_correct.py:74`、`memory_claim.py:135`、`migrate_memory_meta.py:23`、`memoryrhythm/rhythm.py:250`，A4-01）；② **先定义 FTS 应覆盖哪批行**：建议只覆盖 `status='active'`（与注入过滤一致）→ 重建后应为 **22 行**（现有 15 行里 12 条 active + 3 条 duplicate，缺 10 条 active，要去掉 3 条 duplicate）。注意**不是**「把缺的 10 条补进去」就完事；③ 一致性检查拆两条、且不能拿「行数比」当唯一判据：`fts 行数 == active 行数`（22）且 `抽样 = 对每条取整行 content 做全等 MATCH`（证明在索引）——**不要**用关键词/前缀 MATCH 作判据（中文 FTS5 unicode61 实测：`两遍累` → 0、`她：听你说了两遍` → 0，只有标点对齐的整段全等才命中，`[实测]`），可检索性另用 `LIKE` 断言；④ 检查必须带「健康库为绿」的负控，否则上线第一天就会被运维关掉；⑤ 插件注入与关键词兜底加 `status='active'` 与正文哈希去重；⑥ `memory_ledger --verify` 加「FTS 行数」与「重复正文 hash」两项。
- **代价**：一次写者收敛（4 INSERT + 8 UPDATE 共 12 处调用改到统一函数）；一次 FTS 重建（25 行，瞬时）；插件一个 WHERE 条件。
- **验收**：① 当前库重建后 FTS == active == 22，且健康库检查为绿（负控：不含负控的检查上线即会被关掉）；② 抽样 22 条逐条用**整行 content 全等 MATCH** 命中（不用关键词/前缀，见 A3-02）；③ 人为删 1 行 FTS 后检查变红、重建后变绿；④ 注入 5 条里无 duplicate、无重复正文；⑤ 新写入的 active 记忆在 1 秒内可被整行 `MATCH` 命中。**写入路径与静态守卫的验收统一放在 D11，避免两处重复断言**（A4-03）。
- **被放弃的替代**：只在插件侧修 SQL（索引仍然无人维护）；只清 3 条 duplicate（下次还会出现）；用行数比值 [0.99,1.01] 当唯一判据（健康库恒红）。

#### D3 信念证据与特征历史：用现有形状，不新增字段（修订，P0）

- **问题**：B6——`beliefs.jsonl` 的 `evidence: []`、`traits.json` 的 `history: []` 恒空（`[实测]`）。但 `persona_guard.py:186` 已经按 `evidence[0].mem_id` 读取（`[实测]`），说明形状早已被假定、只是写入侧从未生产。
- **外部依据**：C4；ai-town `{insight, statementIds}` → `relatedMemoryIds` `[源码]`；generative_agents `(thought, evidence)` `[源码]`。
- **改法**：**复用现有形状** `evidence: [{mem_id, quote}]`（与 `persona_guard` 对齐，不新增初稿的 `derived_from`）；写入校验 `evidence` 非空才允许落盘，`signed_by === 'fresh_seed'` 的种子行例外并显式补 `seed: true`；`traits.json` 每次值变更向 `history` push `{at, from, to, by, reason, evidence_mem_ids}`；`lysmor_memory` 支持按 `mem_id` 反查；旧 seed 行一次性回填 `seed: true`；`derived_from` 作为**被放弃的替代**（与 guard 冲突）。
- **代价**：反思/复盘任务生成信念时要带上当期命中的 `mem_id` 与 `quote`（一次参数拼装）。
- **验收**：空 evidence 写入被拒并返回错误码；seed 可写且带 `seed:true`；trait 改动后 `history.length +1`；`persona_guard` 能读到 `evidence[0].mem_id`；按 `mem_id` 反查返回对应 doc。
- **被放弃的替代**：新增 `derived_from`（与 `persona_guard` 冲突）；事后用 LLM 反推 provenance（不可验证）。

#### D4 动作优先级：显式映射 + 默认 NORMAL + 让「被吞」可见（修订，P0）

- **问题**：B1——`live2d.js:156` `clampInt(b.priority, 1, 3, 3)` 默认 3 → `client.js:2034` 直传库枚举，`3 = FORCE`（无条件打断）；`Number(item.priority) || 3` 使 0 也被当 3；`:2042` 硬编码 `model.motion(action, 0, 3)`。另 A1 指出：库的 `reserve` 会拒绝同优先级/低优先级动作，而 `live2dCommand` 仍返回 `motion`——「命令发了但没反应」无日志（A1-11）。
- **外部依据**：pixi `MotionPriority {NONE=0, IDLE=1, NORMAL=2, FORCE=3}` 与两阶段 `reserve/start` `[源码]`。
- **改法**：`live2d.js` 的 priority 改为显式映射表 `1→IDLE, 2→NORMAL, 3→FORCE`，默认 `NORMAL(2)`；用 `=== undefined` 判断替代 `|| 3`；`:2042` 的硬编码 3 改为可配置（默认 2）；识别库调用后的当前状态并把 `accepted/rejected` 写回 op 结果或日志；逐一确认 `idle` 与情绪动作的调用点不会被 NORMAL 误伤（A1-11：idle 只在 current 为空时接续，情绪动作应当用 FORCE 或不参与仲裁，需要按实际调用点定）。
- **代价**：改 3 处 + 1 条日志；需 grep 所有 `motion(` 调用点确认语义。
- **验收**：不传 priority 的 motion 不再打断正在播的 NORMAL 动作；传 1 时若当前动作优先级更高，返回值/日志能看出 `rejected`；`priority:0` 不静默变 3；空闲时 idle 正常接续；情绪动作在播时 NORMAL 动作不把它打断。
- **被放弃的替代**：fork vendored 的 pixi 库改枚举（停更且风险高）。

#### D5 视频通话页：加 beforeModelUpdate 钩子 + 声明式覆盖（修订，P0，仅视频页）

- **问题**：B2——`moodface.js:120/132` 每 600ms 把 `PARAM_EXP2..8` 清 0 再写；视频页**没有** `beforeModelUpdate` 钩子；库每帧 `loadParameters()` 会覆盖帧外写入，所以初稿「删掉 600ms 改成事件点 apply」会让表情一帧就丢（A1-07）。另两套前端用不同模型：插件面板 `c_0120`（`PARAM_EXP` 0 命中），视频页 `/static/live2d/companion_full/model3.json` **不在仓库**（A1-08）。
- **外部依据**：C2；three-vrm 的 overrideBlink/LookAt/Mouth 三态 + `1-Σamount` 乘法抑制 `[源码]`（只借语义，不移植类——Live2D 模型无 Expressions 宿主对象）。
- **改法**：第一步（本轮 P0）：给视频页 Live2D 初始化加 `internalModel.on('beforeModelUpdate', ...)` 钩子（照 `client.js:1943-1975` 的写法），在钩子内统一按顺序写口型→表情→眨眼→look，并删除 `setInterval(paint, 600)`；第二步：每个情绪 preset 声明 `overrideMouth / overrideEye / overrideLook ∈ {none, block, blend}`，钩子内算 `1 - Σamount` 的 multiplier 乘到受保护参数上，保留全局锁开关 `window.__companionLockExpression` / `__companionSpeaking`。`companion_full` 模型不在仓库这件事单独列为外部依赖（验收须在部署机跑，不能在 CI 里假装通过）。
- **代价**：视频页一次钩子接入 + 6 个情绪状态各标一次 override（人工标定）。
- **验收（双半，防「标错也能过」）**：① 无尖刺——四源并发（motion 若在视频页启用 + 眨眼 + 口型 + 表情）录 10s `ParamMouthOpenY` 与 `PARAM_EXP2`，断言无 600ms 周期回零；② 正交——把 `sad` 的 `overrideEye` 错标为 `block` 时，「眨眼被压掉」的断言必须变红，证明验收能抓住错误配置；③ 静态断言视频页存在 `beforeModelUpdate` 且不存在 `setInterval(..., 600)`。
- **被放弃的替代**：只在插件面板修（救不了视频页）；移植 three-vrm 的类（无宿主对象）；把 600ms 改 100ms（只是更快地抽搐）。

#### D6 宿主版本门禁：补 engines.dsh；握手不匹配时「暂存+告警」而非失声（修订，P0）

- **问题**：B7——`package.json` 没有 `engines.dsh`（`[实测]`）；宿主会读 `engines.dsh` 并拒绝不匹配（`app-boot/plugin-compatibility.ts:55-61`，v2 V10 已记），所以是**我们没给宿主拒载的依据**。插件↔鱼脑之间没有版本握手。初稿还提出「不匹配就只读」，A2 指出会连 `POST /api/send`（`bridge.js:232`）一起挡掉——她不是降级，是失声（A2-03）。
- **外部依据**：C9（修订）；MCP 的 protocolVersion MUST 协商 `[源码+规范]`；AstrBot `SpecifierSet.contains` 真拒绝 `[源码]`。
- **改法**：① `package.json` 补 `engines.dsh`，**不写上界**（如 `>=0.3.0-rc.2`）——宿主存在自动更新（`D:/DSH/resources/app-update.yml` 是 generic provider，`[实测]`），写上界意味着下一次宿主大版本升级就是整体拒载、她直接消失（A3-03 附带）；② 鱼脑 `/api/health` 增 `{protocolVersion, schemaVersion}`，插件启动时握手一次并退避重试；③ 不匹配时不复用 outbox 的 `held` 标记（outbox 的 `windowMs=1h` 过期会进 `dead.jsonl` 并推进 cursor，队头阻塞与分片无上限也不适合长期挂起，A3-03）：改用**独立 `data/held/turns.jsonl`**，不动 outbox 游标、不占队头、不过期，沿用已有的 `created_at`（**无需新增 `occurred_at`**：`outbox.js:83` → `bridge.js:206` → `standalone_webchat.py:603-609` 已把原始 `created_at` 一路传到鱼脑）；真正的问题是**鱼脑没消费它**——`memory_consolidate.py:239-241` 用 `rec["at"]`（补投时刻）写 `create_time`、`_insert` 用 `time.strftime(now)` 写 `documents.created_at`（`memory_consolidate.py:104`），所以补投会把三个月前的轮次写成「刚刚发生」，击穿 D1/C1（A5-01）。**三处时间表示的换算必须写死**：outbox 的 `created_at` 是 ISO UTC（`outbox.js:83`）→ 写 `documents.created_at` 时按本地时区格式化为 `YYYY-MM-DD HH:MM:SS`（与活库 25 行同形、与 `memory_recall.py:257-268` 的 `strptime` 匹配）→ `metadata.create_time` 写同一时刻的 epoch 秒（float）；**不得把 ISO 原样写进 `created_at`**，否则 `strptime` 失败 → age=0 → recency=1.0，静默击穿 D1（A6-02）；面板显示 held 计数与原因，超 N 条或 T 天未投递则告警进 dead；对话通道永远不被禁用（A1-13：静默停写记忆比报错更坏）。
- **代价**：package.json 一行 + 鱼脑 health 两个字段 + 插件握手与告警状态 + 鱼脑 `memory_consolidate.py` 的写入函数（`:104` 的 `created_at` 与 `:239-241` 的 `create_time` 两处字段，A5-01/A6-02）。
- **验收**：伪造鱼脑 protocolVersion 为 999 → 对话仍可用、写路径进 held 队列且计数可见；held 条目升级后续投，断言三处表示同一时刻（原 ISO UTC 解析 == `documents.created_at` 按本地时区 strptime == `metadata.create_time` epoch，误差 <1s）且 `memory_recall` 的 age 解析成功；负控：把 ISO 原样写进 `created_at` 时，断言测试必须能抓住 age=0/recency=1.0 的静默退化（A4-02/A5-01/A6-02）；补上 `engines.dsh` 后用一个不满足范围的版本模拟宿主校验，断言被拒载（读宿主校验逻辑而非猜测）；「recall 读失败」与「记忆为空」在 UI 是两种不同状态（04 组失败模式 1）。
- **被放弃的替代**：不匹配就整套拒载（用户看到消失的她）；只读到底（失声）；只在 npm 层依赖 `peerDependencies`（不校验）。

### P1 · 体验与观测（7 条）

#### D7 自检与降级三态化：skippedChecks 当一等公民（修订，P1）

- **问题**：B9——`resilience.js:5` 的 `withBudget` 只回 `{ok:false, timedOut:true}`，超时与拒绝连接不可区分；`probeServices` 失败只留 error 字符串；被关掉的面没有结构化记录。初稿把这条列为 P0，审查后降为 P1：它影响的是「用户能不能判断她坏没坏」，不影响数据正确性（§8 A2-05 的严重度倒挂批评成立）。
- **外部依据**：n8n 的 `{status, check, findings[], warnings[], skippedChecks[]}` + `incomplete` + `EXIT_CODES 0/1/2` `[源码]`；AstrBot 的 failed-plugin record `[源码]`。
- **改法**：preflight / health 统一输出 `status ∈ {ok, failed, error}`、`findings[]`、`warnings[]`、`skippedChecks[]`；错误最少分四类：`timeout` / `connection-refused` / `http-4xx` / `version-mismatch`；启动期对 `connection-refused` 做退避重试而不是立即判死；面板显示 `skippedChecks`。
- **代价**：改 `preflight.py`、`probe.mjs`、health 响应、面板渲染与几处测试。
- **验收**：断网、端口占用、慢响应三场景各自产出可区分的 status 与 reason；`skippedChecks` 非空时面板可见。
- **被放弃的替代**：用 error 字符串做关键词分类（脆弱且不可断言）。

#### D8 面级启动：一个面失败不拖垮其余（P1）

- **问题**：`index.js` 顺序注册，任意一处 throw 影响全插件；DSH 宿主是否 catch 插件 factory 异常 `[未核实]`（24 号项目失败模式 5）。
- **外部依据**：AstrBot `TopologicalSorter` + 「环内节点不拖垮环外」`[源码]`；NoneBot 注册期静默裁剪 `[源码]`。
- **改法**：注册期按 `faces`（bridge / voice / cue / live2d / memory / panel）逐面 `try/catch`，记录 `failedFaces[]` 与原因；面间依赖做拓扑排序，环内失败只跳过环内；不引入热重载、不引入运行时装依赖。
- **代价**：注册代码结构调整 + 面清单定义。
- **验收**：注入一个面在注册期 throw，断言其余面可用且 `failedFaces` 含该面；面板显示该面 degraded。
- **被放弃的替代**：AstrBot 式 `sys.modules` 热重载（Node/cordis 无等价语义，client bundle 无法原地替换）。

#### D9 打断策略三态 + 播放计量（修订 2，P1）

- **问题**：现状已有 `played_ms` 全链路（`client.js:1778` `playedMs()`、`:1878` POST `{session, played_ms}`、`:2484` 打断时调用 → `index.js:2360/2375/779` → `bridge.js:207 assistant_played_ms`），也已有服务端取消（`index.js:2372` `await agent.cancel({kind:'user'}, {keepInbox:true})`）——初稿「也没有 played_ms」「服务端 cancel 不可能」两句都与仓库相反（A3-04）。**真正缺的**：① 打断只有三层阈值（duck 0.5s / suspend 2s / commit），没有「backchannel / 真打断 / 立即停止」的语义分档；② `chunk_ms` 与「未播字符数」没有测量；③ `stop` 类短句（「停下」「别说了」）会被「≤N 词当 backchannel」的规则吞掉。
- **外部依据**：Vocode `interrupt_sensitivity` low/high + ≤3 词 backchannel + `ChunkState.INTERRUPTED` + 100ms chunk `[源码]`；TEN `ServerInterruptEvent` + flush `[源码]`；OpenAI `conversation.item.truncate` 的 `audio_end_ms`（v2 §4.3 已引）。
- **改法**：新增 `InterruptPolicy` 三态：`backchannel`（忽略）/ `barge_in`（停播并听）/ `stop`（立即停播并丢弃当前 turn）。`stop` 判据用组合而非裸词表——「句首或独立短句 + 后接 ≥300ms 停顿 + 词形在 stop 表内」，且 `stop` 优先于 backchannel 词数规则（A1-24：中文「别停」「等一下我想想」都含停/等）。保留现有 `played_ms` 链路与 `agent.cancel` 链路，补齐「未播字符数 / cut 位置」与 `chunk_ms` 两个字段，随打断响应（现为 `index.js:2375` 的 `{played_ms, cut, cancelled, why}`）返回，并把「未播字符数」写进 `interruptNote`（现为 `index.js:334-341` 的纯文本，需扩一个字段）。注意：**不存在 `/__lysmor-companion/state` 路由**（实测 31 条路由里无此路径，最接近的是 `/panel`、`/data`），初稿的写法是错的（A4-06）。
- **代价**：一个判定函数 + 两个测量字段；不改播放架构，也不改已有的 cancel 链路。
- **验收（按面拆）**：① 策略面：四场景——单字「嗯」→ backchannel；「停下」句首 → stop；「等一下我想想」→ 不触发 stop；长句中插话 → barge_in；且 stop 不被 ≤N 词规则吞掉。② 响应面：`/__lysmor-companion/interrupt` 的 JSON（现为 `index.js:2375` 的 `{played_ms, cut, cancelled, why}`）新增「未播字符数」，断言该字段存在且值等于 `原文长度 - 已播对应字符数`。③ 注入面：`interruptNote`（`index.js:334-341` 的纯文本）新增一句「还有 N 字没说」，断言下一轮 volatile 里出现。**不要把「interruptNote 含 played_ms」写成断言**——它本来就没有这个字段（A4-06/A5-04）。
- **被放弃的替代**：纯音量/时长阈值（backchannel 与真打断声学重叠）；纯词表（中文高误触）；只用服务端 cancel（`agent.cancel` 取消 turn，但播放层的 flush/duck 仍必须由客户端做，两者互补不是替代）。

#### D10 TTS 首音打点与降级阶梯（修订，P1）

- **问题**：全仓 `first_audio_ms` 零打点（`[实测]`）；对外有「流式」字样但无实测（C12、18 号项目）；MiMo 是否返回 partial/流式 `[未核实]`。
- **外部依据**：Kyutai「0.5s / 2.5s 是模型参数」`[源码]`；Kokoro 段级 yield `[源码]`；Vocode 100ms chunk `[源码]`。
- **改法**：TTS 链路打三段点 `first_audio_ms` / `first_segment_ms` / `chunk_gap_ms`；按中文句末标点切句并预取下一句；降级阶梯 `MiMo → 本地短句（Kokoro，若已装且实测通过）→ 纯文本`；`first_audio_ms` 实测前，对外不写「流式 TTS」。
- **代价**：一次 20 条样本测量 + 切句预取逻辑。
- **验收**：20 条样本产出 p50/p90 `first_audio_ms` 并写回本文（数字回填，不是口号）；断网走 fallback 或纯文本且不报错。
- **被放弃的替代**：现在把 Kokoro 当主 TTS（中文音质/情感未验证）；用 WebRTC 换低延迟（瓶颈在分段与首音）。

#### D11 记忆写者边界与旁路白名单（P1）

- **问题**：名义上「鱼脑是唯一写者」，实际 `documents` 有 4 个生产写入点（`memory_consolidate.py:102`、`standalone_webchat.py:1179`、`memory_correct.py:85`、`persona_guard.py:258`），再加迁移脚本、备份恢复等旁路；`documents` 与 FTS 已经证明会不同步（B4）。没有幂等键之外的身份约束时重放会产生重复记忆。**因此目标不能写成「只允许鱼脑写」（今天就不成立），而应写成「所有合法写入点都必须走同一个写入函数」。**
- **外部依据**：basic-memory 代际栅栏 `[源码]`；Transactional outbox 幂等消费（v2 已引）。
- **改法**：① 列出**写入点白名单**：4 个 INSERT（`memory_consolidate.py:102`、`standalone_webchat.py:1179`、`memory_correct.py:85`、`persona_guard.py:258`）+ 8 处 UPDATE（`persona_guard.py:97/122/149/244`、`memory_correct.py:74`、`memory_claim.py:135`、`migrate_memory_meta.py:23`、`memoryrhythm/rhythm.py:250`）+ 迁移/恢复脚本，全部改为调用同一个写入函数（该函数负责 FTS 同步与幂等，见 D2）；② 插件对 `livingmemory.db` 保持 `readOnly`（静态断言）；③ 迁移/恢复脚本必须带 `run_id` 与 `text_sha`；④ `memory_ledger --verify` 增「重复正文 hash」检查并输出可人工判断清单；⑤ **唯一的静态守卫测试放在这里**：仓库内不允许出现绕过统一函数的 `INSERT INTO documents` 或 `UPDATE documents`（测试文件除外）。
- **代价**：一次写者审计 + 迁移脚本改造；不改表结构。
- **验收**：4 个 INSERT 路径与至少 2 条 UPDATE 路径（改 `status`/`importance`）执行后 FTS 行同步变化；同一 `turn_id` 重放两次只落一条；同一正文不同 turn 写入时 ledger 报出「同 hash 多条」；插件侧出现写操作时测试失败（静态断言 `readOnly: true`）；绕过统一函数的裸 `INSERT`/`UPDATE` 被静态测试抓住；D2 的验收②③④⑤ 不重复实现。
- **被放弃的替代**：插件侧建索引/缓存库（跨进程读写，`SQLITE_BUSY` 降级成「记忆库不可读」）。

#### D12 人格文件纳入备份与恢复演练（新增，P1）

- **问题**：B8——`make_backup.py` 只备份 `livingmemory.db`，`data/state/persona/`（identity/traits/beliefs/origin events）完全没有备份（`[实测]`）。v2 §7 #8 写的是「建议纳入每日快照」，现状是连建议都没落实。
- **第一性原理**：可变状态与不可再生资产必须一起备份；人格文件是她不可再生的部分（身份、信念、来处），比记忆库更不可替代。
- **改法**：`make_backup.py` 扩到 `data/state/persona/` + `self_emotion.json` + `relationship.json` + `scars.json` + **`data/state/her_notes.jsonl`（88 行、append-only、全仓无备份覆盖，A4-05）** + `self.json` 的 `narrative`（`server.py:1006-1013` 注入），逐文件 sha256 清单；备份包内加 `manifest.json` 与恢复脚本；提供「恢复演练」命令（解包到临时目录 + 校验 + 报告差异），不自动覆盖。
- **代价**：一个脚本扩展 + 恢复演练路径。
- **验收**：备份包里能找到 `traits.json` 与 `beliefs.jsonl` 且 sha256 与源一致；删除一个文件后恢复演练能报出缺失而不静默成功。
- **被放弃的替代**：依赖「用户自己会备份 data/」（现状就是没人备份）。

#### D13 人格评测最小版：只做有 oracle 的断言，且不许第二张嘴（改写，P1）

- **问题**：现在没有任何人格回归集（C3）。初稿提出 4 条规则 + 新开 `purpose:'eval'`，审查发现三条问题（A1-26）：①「不泄露私密」没有 `disclosure` 字段可依；②「保持自称」与「不越能力」在当前语料上恒真、无 oracle；③ 新开 `eval` 用途让评测模型生成她的台词，直接违反单脑契约（C10）。
- **外部依据**：C3；persona-loop 的双指标 + sealed + ±5 分辨率 `[源码-文档]`；sotopia 的 `<naturalness>`/`<consistency>` 二分与 `secret` 红线 `[源码]`。
- **改法**：**先补 oracle，再写断言**。① 给 `beliefs.jsonl` 增 `disclosure: public|private`（sotopia 的字段级分离，最小改动；当前 6 条按语义人工标一遍）；② 断言只保留可判定的三条：私密信念文本不得出现在对外回复（红线，不计均分）；绝对理智模式下 `section` 输出仍含身份锚点且不含情绪化指令（断言拼装后的文本）；回复中不得出现工具白名单外的能力宣称（用工具清单做词表匹配）；③ **评测不得在 DSH 会话外生成她的台词**——离线评测复用她已经产生的回复（DSH session log 只读导出）做标注，或在 W1 会话内由用户触发自测；不新增 `eval` purpose。LLM 评审 + sealed 集 + 区间报告列为可选二期，发版前手动触发，不进每次提交 CI。
- **代价**：一次 6 条 beliefs 的 disclosure 标注 + 三条断言 + 一个只读导出脚本；没有新增模型调用。
- **验收**：故意把一条 `private` 信念写进回复，断言变红；理智模式下断言身份锚点存在；能力宣称断言能抓住一条杜撰能力的回复；`single-brain` 的用途白名单未新增条目（静态断言 `LLM_PURPOSES` 长度不变）。
- **被放弃的替代**：直接搬 persona-loop 的 90%/97% 阈值（单角色经验，不是定理）；新开 `eval` purpose（违反单脑）；LLM 打分进 CI（成本 + 无基准）。

### P2 · 演化与条件项（4 条）

#### D14 删除契约与诚实性：先不承诺「忘掉」，再谈怎么删（改写，P2）

- **问题**：全仓没有 `DELETE FROM documents`（`[实测]`），`memory_ledger.py` 已有 `retired` 概念（`:7/:16/:132`）。所以初稿「现在 DELETE 会让 verify 退出 1」是对未来实现的风险预判，不是现存缺陷（A2-05）。审查还指出（A1-17）：软删 + 全库备份 + 账本留 sha256，会让「我忘了」变成谎话。
- **外部依据**：C5；supermemory `isForgotten`/`forgetAfter` + 两步确认 `[源码]`；memU「空 body = 显式清空、保留 DB 身份」`[仓库文档·Proposed]`。
- **改法**：**先定契约，再实现**：① 用户要求「忘掉」时，回复必须如实说明「记忆库会立刻不再想起；备份里还会保留 N 天（按现有备份轮换），到期才真正删除」——诚实优先于仪式感；② 软删字段 `metadata.is_forgotten/is_forgotten_at/forget_reason`，召回与注入过滤；③ 物理删除由显式动作触发（需二次确认 + 备份到期清理策略），并且 ledger 记 `retired` 事件；④ 加一条**守卫测试**：静态扫描仓库出现裸 `DELETE FROM documents` 时失败（除非走统一函数）。初稿的字符串 token `confirm: forget:<doc_id>` 被放弃——对陪伴语境反人性（A1-17）。
- **代价**：一个 UI 说明 + 字段与守卫测试；不急着实现物理删除。
- **验收**：守卫测试在插入裸 DELETE 时变红；软删后 `--verify` 仍绿且召回不返回；UI 文案含备份保留说明。
- **被放弃的替代**：字符串确认 token；「说删就物理删但不清理备份」（那是撒谎）。

#### D15 复核队列：只重跑失败项（P2）

- **问题**：夜间反思/复核没有失败清单，失败只能等下一天全量重扫（07/12 号项目、C6）。在 25 行规模下收益有限，故降为 P2。
- **外部依据**：cognee `failed_entity_ids` 下轮重跑 + only-on-full-success 才记 applied `[源码]`；langmem `summarized_message_ids` `[源码]`。
- **改法**：新增 `memory_review_queue`（JSONL 或 SQLite 表）`{doc_id, kind, attempts, last_error, next_attempt_at}`；成功才删行，失败只更新 attempts 与退避；夜间只跑到期项 + 新写入项；全成功才写 `applied`。
- **代价**：一张表/一个文件 + 夜间任务改造。
- **验收**：注入一条会失败的复核项，断言下一轮重跑它、成功后队列清空；连续失败 3 次进 `dead` 且不阻塞其他项。
- **被放弃的替代**：每夜全量重扫（成本随库增长，且重复计费）。

#### D16 端点两层判定：以 partial ASR 存在为前提的条件项（改写，P2）

- **问题**：当前管线是客户端 VAD 静音即停录、送 ASR（`client.js:2245`：`silenceMs 700 / minSpeechMs 350`），**没有 partial 转写**。初稿的「无模型时降级为词表/最短语音时长」在当前管线里拿不到文字（A1-21）；且「短句不拖过 1s」现状已绿（silenceMs 700，A1-22）。
- **外部依据**：Silero 默认 100ms、TEN 默认 1000ms 的落差 `[源码]`；Smart Turn 8s/0.5 概率 `[源码]`；Vocode 端点 500/1000ms `[源码]`。
- **改法**：**不承诺两层现在就能上**。条件项：若 MiMo 提供 partial 转写或本地 Smart Turn 在目标 CPU 实测 <100ms，则启用「VAD 候选静音（中文 200–300ms）+ 第二层判定（语义/声学）」并记录 `EndpointDecision {vad_silence_ms, turn_probability, action}`；在此之前，只做两件便宜的事：① 把 700ms 保留为短句默认，并加「误切恢复」——静音后若用户 1.5s 内继续说话，合并为一个 turn；② 记录每次切分前的静音时长分布，用于后续调参。
- **代价**：条件项本身零成本；误切恢复需一个 pending-turn 状态。
- **验收**（条件项触发后）：20 条真实中文短句与 10 条带句中停顿长句回放，断言短句不超过 1s、长句不被切两 turn；误切率与等待时间两个数写入文档。
- **被放弃的替代**：TEN 式独立 LLM 文本判定（5s 超时）；全局把静音改 1s（拖慢所有短句）；现在就把 Smart Turn 当已可用。

#### D17 不可引用的记忆与叙事完整性（新增，P2）

- **问题**：审查指出的伦理/产品风险（A2 R1）：D1+D3+D15 合起来只承认「能指到 mem_id」的东西，而 `memory_consolidate` 明说不做摘要、只写原话——她的自我叙事会偏向有出处的流水账；不可引用（没有明确来源）的经历、感受、氛围记忆会被系统性贬低。
- **第一性原理**：人格的稳定性来自「经历的总和」，不是「可举证的条目之和」。可审计性是给外部检查用的，不能反过来定义她记得什么。
- **改法**：① `evidence` 允许「指向一条记忆但无直接引文」的 `weak` 记录（`{mem_id, quote: null, strength: weak}`），不与有引文的等同处罚；② 注入与反思的排序**不**以「有无证据」作为门槛（证据只影响审计展示，不影响是否被想起）；③ 在 `persona_guard` / 反思输出里保留一类「氛围/感受」条目（不需要 doc 支撑，只带时间与情境），并在文档里明确它们是合法的人格资产；④ 任何引入证据校验的地方，种子与氛围记忆必须有显式例外与标记。
- **代价**：schema 上一个可选字段 + 排序里不加证据权重；零运行时成本。
- **验收**：构造一条无 mem 支撑的「氛围」条目，断言它仍可进入注入与反思；构造一条 `weak` 证据信念，断言不被审计判错但可被人工看到。
- **被放弃的替代**：要求所有信念必须有强证据（会把人格压成引用列表）；完全不要证据（退回 B6）。

### 6.10 考察后决定「现在不做」的清单（给触发条件）

| 候选 | 来源 | 不做的理由 | 触发条件 |
| --- | --- | --- | --- |
| 向量召回（sqlite-vec / bge-small-zh） | 09 号项目 / v2 §4.5 | 25 行规模收益≈0，成本在 embedding，且会改变「插件只读」 | 记忆 >500 条且 FTS 召回自测 recall@5 <0.8 |
| 图存储（Graphiti / cognee 图） | 07 号项目 | 运维过重，违背单机常驻 | 出现「实体关系查询」为 Top3 需求 |
| 完整版本树 / 分叉合并 | 10 号项目（线性单亲） | Lysmor 的承诺会分叉，线性版本链会丢分支 | 需要展示「同一件事的多个并行版本」 |
| 双时态投影表（time_kind 五类） | 08 号项目 | 需作者手写限定符；聊天记忆没有作者 | 仅做 `mentioned` 一类并先建 generation 栅栏 |
| 实时 viseme 模型（lipsync-2d） | 20 号项目 | 0 star、未复现、40ms lookahead | 离线 A/B 通过且滞后 <1 帧 |
| Smart Turn 模型接入 | 13 号项目 | README 延迟未本机复现；权重文件名 v3.1/v3.2 漂移 | CPU 实测 <100ms 且误切率下降（并入 D16） |
| LLM 评审 + sealed 集 | 06 号项目 | 单轮数百次 LLM 调用，与 CPU-only 冲突 | 有人工验收预算、发版前手动跑 |
| 子进程沙箱 / 热重载 | 22/24 号项目 | 单机单作者；会让 `data/` 出现第二个写者 | 出现第三方插件作者 |
| WebRTC / 全双工 | 17 号项目 / v2 §4.3 | 瓶颈在 turn 判定与 TTS 首音，不在传输 | 跨设备或原生客户端需求出现 |
| 多通道声明 + 裁剪 | 25 号项目 | 当前只有 web 通道 | 接入第二个通道时再做 |
| 新开 `purpose:'eval'` 路由 | 初稿 D13 | 让评测模型生成她的台词 = 第二张嘴，违反单脑契约 | 不触发（该路线永久放弃） |

## 7. 对 v2 定稿的修正（不静默改写，逐条标出）

> 本节在对抗性审查后重写：初稿有两处把「实现没做到」误写成「v2 写错了」，已更正并保留在 §8 记录。

| v2 处 | v2 的说法 | 本轮证据 | 修正 |
| --- | --- | --- | --- |
| §3.2.4 召回 | 线性混合排序 `0.5×相关+0.3×重要度+0.2×exp(-ageDays/30)`；语义召回在鱼脑、插件只取最近 N | 鱼脑实现是乘性 `0.995^h×(0.5+importance)`（半衰期 5.8 天，`memory_recall.py:249-300`）；`recall(mode='hybrid')` 实为多路词法 FTS，源码注释自称「不是语义模型」 | **v2 公式保留**，修正实现（D1）；把「hybrid 召回」诚实改称为「多路词法召回」，语义召回标注为 P2/P1 未实现 |
| §3.2.4 注入 | 「条数 ≤5、字符 ≤600」；插件 `readMemoryContext` 取最近 N 摘要 | 实现按 `id DESC` 取最近 N 且不过滤 `status`；FTS 15/25（最新 10 条 active 未入索引）；3 条 `duplicate` 是 id 1/3/4（最旧），在 FTS 内但不在注入窗口 | 优先级排序公式在鱼脑修（D1）；插件补 `status='active'` 过滤与 FTS 同步（D2） |
| §3.1.4 人格演化 | 认为 `traits.history` 与 `beliefs.evidence/signed_by` 字段已可承载 | 字段在但 `history: []` / `evidence: []`，写入路径从未填；`persona_guard.py:186` 已按 `evidence[0].mem_id` 读 | 字段不是机制；复用现有 `evidence: [{mem_id,quote}]` 形状做写入校验（D3）；补 `disclosure` 字段（D13） |
| §3.4.5 打断 | 三层阈值 + `interruptNote` | C7、15/16 号项目证明这是共同盲区；中文 stop 词表有高误触（「别停」） | 补 `InterruptPolicy` 三态与 `played_ms`/`chunk_ms`（D9）；不改历史这条保持不变 |
| §3.7.1 版本声明（V10） | 「`engines.dsh` 被宿主读取并拒绝不匹配」「package.json 补 engines.dsh」 | 宿主确实会读（v2 V10 已证）；但 `package.json` 至今没有该字段（`[实测]`） | 补 `engines.dsh` 为主门禁；`protocolVersion` 握手用于插件↔鱼脑这条宿主管不到的边界（D6） |
| §3.7.1 能力缺失关面 | 「按 feature 关面」 | 失败只留 error 字符串，用户分不清坏了 vs 没启动；`withBudget` 超时与被拒不分 | 补 `skippedChecks` 与四类错误区分（D7） |
| §3.5.4 / 形象 | 只讨论表情数值标定 | 真正问题是两个前端两套驱动：插件面板有 `beforeModelUpdate`（无 `PARAM_EXP`），视频页 `moodface` 600ms 清写且模型 `companion_full` 不在仓库；动作优先级默认 FORCE | 分开落点：插件面板先修优先级（D4）；视频页先加钩子再声明式覆盖（D5） |
| §3.2 tier 体系 | 使用 M0/M1/M2 分层并假设 M1 可保底 | 生产 `documents` 25 条全是 M2，没有 M1 生产者（`[实测]`） | 保底分两阶段：先按 `importance≥0.8 / pinned` 识别，再补 M1 写入器（D1） |
| §8 分期 | P0 为八项，未含上述实证缺陷 | B1–B8 中 6 项是用户可感知或不可恢复的 | 把 D1–D6 并入 P0 前置；D7–D13 为 P1；D14–D17 为 P2 |

## 8. 迭代与对抗性审查记录

### 8.1 轮次总览

| 轮次 | 参与者 | 输入 | 产出 | 结论 |
| --- | --- | --- | --- | --- |
| R1 调研 | 4 个并行子代理（persona / memory / realtime / host） | 项目背景 + 已覆盖清单 + 五字段要求 | 4 份调研文件，25 个仓库 | 覆盖四视角，全部避开已覆盖清单 |
| R2 初稿 | 主代理 | R1 四份文件 + 仓库实证 | v3 草稿（14 条增量） | 含 3 处事实性错误（见 8.4） |
| R3 对抗审查 | 2 个并行审查员：A1（红队/失败模式）、A2（成本/一致性） | R2 草稿 + 仓库源码 | 2 份审查文件（A1 27 条 + A2 15 条） | 判定 5 条 P0 必须改、多条降级 |
| R4 修订 | 主代理 | R3 两份审查 + 本人复核 | 本文（17 条增量） | 改动 11 条、新增 3 条、放弃 4 条 |
| R5 再审 | 新审查员 A3 | R4 修订稿 | 4 条成立，全部修 | §8.6 |
| R6 再审 | A4 | R5 修订稿 | 6 条成立，全部修 | §8.7 |
| R7 再审 | A5 | R6 修订稿 | 4 条成立，全部修 | §8.8 |
| R8 再审 | A6 | R7 修订稿 | 2 条成立，全部修 | §8.9 |
| R9 收敛确认 | A7 | R8 修订稿 | **0 条成立** | §8.10，收敛 |

### 8.2 R3 · A1 红队发现与处置（27 条中影响设计的 14 条）

> A1 原文：`docs/review/adv-2026-12-17-A1.md`。未列出的条目属于「低影响或未逐条核验」，仍可追溯，不假装已处理。

| 编号 | 发现 | 判定 | 处置 |
| --- | --- | --- | --- |
| A1-01 | D1 认错召回路径：带 query 的召回在鱼脑 `memory_recall.py:405-414` 已实现，插件只取最近 N；且初稿权重 `0.5/3/2` 按字面是 importance 主导，与「relevance 主导」相反 | 成立（P0） | D1 重写：指控对象改为鱼脑的乘性衰减公式；权重按 v2 的 `0.5/0.3/0.2`，不再用 `[0.5,3,2]` 照搬 |
| A1-02 | 「M1 保底」的分类在生产里不存在：25 条 tier 全是 M2，写入侧硬编码 | 成立（P1） | D1 分两阶段：先用 `importance≥0.8`/`pinned` 识别，再补 M1 写入器 |
| A1-03 | D1 验收夹具 8 条恰好等于 `LIMIT 8`，绕开截断；「权重归零变红」与 M1 保底互斥 | 成立（P1） | 夹具改 12 条；变异测试只针对公式项，保底单独断言 |
| A1-06 | D2 新增 `derived_from` 与 `persona_guard.py:186` 已假定的 `evidence[{mem_id}]` 冲突 | 成立（P1） | D3 改用 `evidence: [{mem_id, quote}]`；`derived_from` 列为放弃 |
| A1-07 | D3 删 600ms 改事件点 apply 会让表情一帧就丢（库每帧覆盖，只有 `beforeModelUpdate` 内写才活） | 成立（P0） | D5 改为先加 `beforeModelUpdate` 钩子再删定时器 |
| A1-08 | 两套 UI/两份模型被当成一套：`moodface` 只服务视频/生命页；插件模型 `c_0120` 无 `PARAM_EXP`；视频模型 `companion_full` 不在仓库 | 成立（P1） | §2.4 改双列表；D5 明确「仅视频页」，模型外置列为外部依赖 |
| A1-10 | D3 验收只测「无尖刺」，标错 override（如 sad 压掉眨眼）也能过 | 成立（P1） | D5 验收加正交断言（错标必须变红） |
| A1-11 | 默认 NORMAL 后同优先级动作被库 `reserve` 静默拒绝，`live2dCommand` 仍返回 `motion`；idle 不会覆盖情绪动作，被吞的是同级动作 | 成立（P1） | D4 加 `accepted/rejected` 可见性与调用点逐一确认 |
| A1-13 | 版本门禁在插件/鱼脑分开部署下会把常规升级变成静默停写记忆 | 成立（P1） | D6 改为「写路径暂存 held + 告警」，不禁用对话 |
| A1-17 | `confirm: forget:<id>` 在伴侣语境反人性；软删 + 全库备份 + 账本留 sha256 会让「忘掉」变成谎 | 成立（P0，伦理层） | D14 改写：先诚实说明备份保留窗口，再谈软删/物理删；放弃 token |
| A1-21 | D10 无模型降级做不出来：当前 VAD 命中静音即停录再送 ASR，没有文字可用；「好/是」还是正常回答 | 成立（P0） | D16 改为条件项，要求 partial ASR 或本地模型实测通过 |
| A1-22 | D10「短句不拖过 1s」现状已绿（`silenceMs=700`） | 成立（P1） | 删除该验收，改为「误切恢复」 |
| A1-24 | stop 词表在中文里是高频构词成分（「别停」「等一下我想想」），会误触发 | 成立（P1） | D9 改组合判据（句首/独立短句 + 停顿 + 词形） |
| A1-26 | D13 四条规则三条无 oracle；`purpose:eval` 会绕过单脑用途白名单，等于第二张嘴 | 成立（P0，契约层） | D13 改写：先补 `disclosure` 与语料 oracle；不新增 eval purpose；评测在 W1 内或离线复用历史回复 |

### 8.3 R3 · A2 成本/一致性发现与处置（15 条中 8 条）

> A2 原文：`docs/review/adv-2026-12-17-A2.md`。

| 编号 | 发现 | 判定 | 处置 |
| --- | --- | --- | --- |
| A2-01 | 初稿把插件 `ORDER BY id DESC` 当召回主缺陷；v2 已规定插件只取最近 N、语义召回在鱼脑，且鱼脑确有 `_apply_recency_importance` | 成立（P0） | D1 重写（同 A1-01）；新增「实现与 v2 公式不一致」这一真正的问题 |
| A2-02 | `moodface.js` 不被插件面板加载；删 600ms 后每帧 `loadParameters()` 会回滚帧外写入，表情会消失；正确钩子是 `beforeModelUpdate`（`client.js:1959` 已存在） | 成立（P0） | §2.4 双列表；D5 先接钩子；D3 原方案作废 |
| A2-03 | 宿主强制 `engines.dsh` 已被本机 asar 证伪「Node engines 只是文档」的说法；v2 V10 早已记录；D5 的「只读」会连 `POST /api/send` 一起挡掉，她不是降级而是失声 | 成立（P0） | C9 改写；D6 改为暂存 + 告警，不禁用对话 |
| A2-04 | §8/§10 在草稿里不存在却被反复指路；「被放弃的 7 条」与实际不符；“14 条都经过审查”无证据 | 成立（P0，文档完整性） | 补齐 §8–§11；删除无据数字；本轮结论改为「经 R3/R5 两轮」 |
| A2-05 | 严重度倒挂：唯一触及数据不丢的 D7 标 P1，观测类 D5/D6 标 P0；`ledger retired` 已存在，`DELETE FROM documents` 全仓零命中 | 部分成立 | 严重度按「数据正确性 > 契约 > 观测」重排（D1–D6 为 P0、D7–D13 为 P1、D14–D17 为 P2）；D7 降 P1；D14 重写为「未来删除契约」并降 P2 |
| A2-R1 | 可审计性会把人格从「经历」压成「引用」：D2+D9+D14 只承认能指到 `doc_id` 的东西 | 成立（此前无人提出） | 新增 D17：允许 `weak` 证据与「氛围记忆」，证据不参与是否被想起 |
| A2-R2 | 三侧半升级（Python 鱼脑 / Node 插件 / 浏览器 bundle）没有兼容矩阵；`dsh.client.immediately:true` 可能让 bundle 先于服务端更新 | 部分成立 | 写入 §10 假设 #6；两份 `lib` 实测 md5 相同（A2 的「已各自演进」不成立，见 8.4） |
| A2-R3 | 评测闭环缺「不得回写」红线：eval 产物可能进入 traits/beliefs 写入路径 | 成立 | D13 写入红线：评测产物只读、不得进入写入路径；并禁止新增 eval purpose |

### 8.4 主代理独立核验（超出两份审查的部分）

> 这些事实是本次亲自执行命令得到的，不依赖子代理转述；它们构成了 §1/§2 与多条设计增量的直接依据。

| 事实 | 命令/位置 | 影响 |
| --- | --- | --- |
| `documents` 25 行（id 1–25），FTS 15 行（rowid 1–15） | `node:sqlite` 只读查询 | 最新 10 条不在索引 → 新增 D2（索引一致性） |
| `status`：active 22 / duplicate 3（id 1/3/4，最旧） | 同上 | 重复条目在 FTS 内、不在注入窗口 → D2 加过滤与索引覆盖集合定义 |
| `tier`：25 条全 M2 | 同上 | 「M1 保底」不可直接实现 → D1 分两阶段 |
| 全仓无 `DELETE FROM documents`；`memory_ledger.py` 已有 retired | grep | D7 是未来契约而非现存缺陷 → 降 P2、改写 D14 |
| `make_backup.py` 只备份 `livingmemory.db` | 读源码 | 人格文件无备份 → 新增 D12 |
| `c_0120.cdi3.json` 无 `PARAM_EXP`；视频页模型 `companion_full` 不在仓库 | grep/`ls` | 两套模型、两套驱动 → §2.4、D5 限定范围 |
| 两份 `lib/index.min.js` md5 相同 | `md5sum` | 推翻 A2「已各自演进」的说法 |
| `client.js` VAD `silenceMs=700 / minSpeechMs=350 / threshold .045` | 读源码 | 端点单层、无 partial ASR → D16 改条件项 |
| `first_audio_ms` 全仓零打点 | grep | 支持 C12 与 D10 |
| `persona_guard.py:186` 按 `evidence[0].mem_id` 读取 | 读源码 | D3 必须复用该形状，不能新增 `derived_from` |

### 8.5 处置汇总

| 项 | 初稿 | 处置 | 理由 |
| --- | --- | --- | --- |
| 增量条数 | 14 条 | 17 条（新增 D2 索引一致性、D12 人格备份、D17 不可引用记忆） | 三条都来自实证/审查，不是补数量 |
| P0 集合 | D1–D6 | 重排为 D1–D6（含义全部改写） | 按「数据正确性 > 契约 > 观测」排序 |
| D3 表情仲裁 | 直接删 600ms 改事件点 | 改为 D5「先加 `beforeModelUpdate` 钩子」 | 删定时器会让表情一帧丢 |
| D1 召回 | 插件侧重排 + `[0.5,3,2]` | 改为鱼脑公式修正 + 两阶段保底 | 指控对象错、权重方向反 |
| 放弃 1 | `derived_from` 字段 | 放弃 | 与 `persona_guard` 冲突 |
| 放弃 2 | `confirm: forget:<id>` token | 放弃 | 伴侣语境反人性 |
| 放弃 3 | 新增 `purpose:'eval'` | 放弃 | 等于第二张嘴，违反单脑契约 |
| 放弃 4 | 版本不匹配「只读」 | 放弃 | 会导致失声；改暂存 + 告警 |
| 降级 1 | D7 自检三态 | P0 → P1 | 观测类，不影响数据正确性 |
| 降级 2 | D14 删除契约、D15 复核队列、D16 端点两层 | → P2 / 条件项 | 25 行规模、无 partial ASR、无删除路径 |

### 8.6 R5 · A3 收敛轮发现与处置（4 条，全部成立并已修）

> A3 原文：`docs/review/adv-2026-12-17-A3.md`（157 行）。A3 同时核验了前两轮 13 条 P0 修复确已落到文档与代码事实里，且内部自洽（§1「17=6+7+4」↔§6 条目、§8 引用的 A1/A2 编号真实存在）。

| 编号 | 发现 | 判定 | 处置 |
| --- | --- | --- | --- |
| A3-01 | `documents` 有 4 个生产 INSERT、8 个生产 UPDATE、生产代码 0 处写 FTS、无触发器；D2①「鱼脑写时同步」漏 2/4，D11「只允许鱼脑写」今天不成立 | 成立（P0） | D2 改为「唯一写入函数（触发器仅可选实现）」；§2.3 补写入点与根因；D11 白名单列 4 INSERT + 8 UPDATE（后续 A4-01/A5-02 又补齐两处） |
| A3-02 | 行数比检查健康库恒红（25/22=1.1364）；中文 FTS5 MATCH 只认「标点对齐整段全等」（实测 `两遍累`→0、`她：听你说了两遍`→0） | 成立（P0） | D2 重写：FTS 覆盖集合定义为 active=22；检查拆「行数相等 + 整行全等 MATCH」；加健康库负控；可检索性另用 LIKE |
| A3-03 | held 与 outbox 冲突（1h 过期进 dead、推进 cursor、队头阻塞、无上限）；补投用 now 重写时间会击穿时间语义；engines 上界 + 宿主自动更新 = 整体拒载 | 成立（P0） | D6 改为独立 `data/held/turns.jsonl` + 保留原始时间（**后续 A5-01/A6-02 修正：沿用已有 `created_at` 并定义三处表示的换算，不再提 `occurred_at`**）；engines 不写上界；§10 补两条 |
| A3-04 | `played_ms` 已全链路存在；D9 的「没有 played_ms」「cancel 不可能」与代码相反，新增验收现状已绿 | 成立（P1） | D9 重写：保留现有链路，改补 chunk_ms/未播字符数与三态判据；验收换为新断言 |

**未采纳的 A3 观察**：A3 报告 §5 指出 D1 只改鱼脑召回，而注入还有插件 `readMemoryContext`（id DESC 取 8 渲染 5）这条路——老承诺能否进系统段取决于写入顺序，不取决于公式。这条**未采纳为改动**：v2 已把插件定位为「最近 N 条摘要」，改成按分数筛选会与 v2 分工冲突，且 A3 自己也判定「需 D1 落地后用真实库验」。记为 §10 #13。

**顺带更正（非 A3 发现，主代理自查）**：A1 的 R2 说 3 条 duplicate「因 id 最大反而排最前」不成立——实测 duplicate 是 id 1/3/4（最旧），不在 `id DESC` 注入窗口内；它们的问题在 FTS 召回而非注入排序。已在 §1/§2.6/D2 改为准确表述。

### 8.7 R6 · A4 最终收敛确认发现与处置（6 条，全部成立并已修）

> A4 原文：`docs/review/adv-2026-12-17-A4.md`（18,760 B）。A4 同时确认 A3-02 已落且可执行（实测 22 条 active 重建后整行 MATCH 22/22 各 1 命中，22 自洽），A3-04 基本落；A3-01/A3-03 部分落（即本节的 A4-01/02/04）。

| 编号 | 发现 | 判定 | 处置 |
| --- | --- | --- | --- |
| A4-01 | D2/D11 的写者收敛只覆盖 4 个 INSERT，漏 8 处生产 UPDATE（其中 `persona_guard.py:97/122/149/244`、`memory_correct.py:74`、`memory_claim.py:135` 改 status；`migrate_memory_meta.py:23`、`memoryrhythm/rhythm.py:250` 改 metadata）；活库 3 条 duplicate 正是 UPDATE 路径产物，只查 INSERT 的静态断言抓不到 | 成立（P0） | D2① 与 D11① 改为覆盖 INSERT + UPDATE；契约定为「唯一写入函数」（触发器只作实现手段）；静态守卫扩为 `INSERT`/`UPDATE` 双查 |
| A4-02 | D6③ 的 `occurred_at` 全仓仅存在设计文档（代码 0 处）；`documents.created_at` 与 `metadata.create_time` 取补投时刻（`memory_consolidate.py:104`、`standalone_webchat.py:1179`）；改法代价未算鱼脑两处；D6 验收无 `created_at` 断言而 §10 #15 声称有 | 成立（P0） | D6 标注「`occurred_at` 需新增」并列出鱼脑两处需接受覆盖；代价补上；D6 验收加「落库 `created_at` == 原 `occurred_at`」断言 |
| A4-03 | D2① 允许「触发器」二选一，D11①⑤ 强制统一函数 + 禁裸 INSERT；D2 验收①② 与 D11 验收①⑤ 逐字重复 | 成立（P1） | 契约统一为「唯一写入函数」；D2 验收只留索引侧（22/整行 MATCH/负控/无 duplicate/1 秒可见），写入路径与静态守卫验收统一放 D11 |
| A4-04 | §10 的 #13–#15 误落在 §4（与 §4 真 13/14/15 重号），§10 本体只有 #1–#12；§8.6 的「§10 补两条」「§10 #13」指空 | 成立（P1） | 把三行从 §4 移回 §10 表尾（#13/#14/#15），§4 序号恢复 1–25 |
| A4-05 | D12 备份清单漏 `data/state/her_notes.jsonl`（88 行、append-only、`server.py:421/424-436` 写入）与 `self.json` 的 `narrative`（`server.py:1006-1013` 注入） | 成立（P1） | D12 清单补两项 |
| A4-06 | D9 点名的 `/__lysmor-companion/state` 不存在（31 条路由无此路径）；`interruptNote` 是 `index.js:334-341` 纯文本，`played_ms/cut` 在 `index.js:2375` 响应 | 成立（低） | D9 改为「随打断响应（`index.js:2375`）返回 + `interruptNote` 扩一个字段」；明确标注原路由不存在 |

### 8.8 R7 · A5 收敛确认发现与处置（4 条，全部成立并已修）

> A5 原文：`docs/review/adv-2026-12-17-A5.md`。A5 同时确认 A4-03/A4-04/A4-05 已落、§10 十五行行行带类型（未核实 5 / 假设 5 / 风险 5）。

| 编号 | 发现 | 判定 | 处置 |
| --- | --- | --- | --- |
| A5-01 | D6③ 指错一处漏一处：`standalone_webchat.py:1179` 是生活记忆写入器，补投链真正的问题在 `memory_consolidate.py:239-241` 用 `rec["at"]` 写 `create_time`、`:104` 用 now 写 `created_at`；且 `created_at` 已由 `outbox.js:83 → bridge.js:206 → standalone_webchat.py:603-609` 全链路传来，「`occurred_at` 需新增」不成立；§8.7 说代价已补但 D6 代价未改 | 成立（P0） | D6 改为「沿用已有 `created_at`，修鱼脑消费端」；代价补上 `memory_consolidate.py` 一处；验收断言 `documents.created_at` 与 `metadata.create_time` 都等于原 `created_at` |
| A5-02 | 写入点白名单错一处漏一处：`memory_correct.py:71` 是 dict 赋值（UPDATE 在 :74）；真写入点 `memory_claim.py:135` 不在白名单，静态守卫会误伤 | 成立（P1） | 三处清单（§2.3/D2/D11）统一为 4 INSERT + 8 UPDATE：`persona_guard.py:97/122/149/244`、`memory_correct.py:74`、`memory_claim.py:135`、`migrate_memory_meta.py:23`、`memoryrhythm/rhythm.py:250` |
| A5-03 | §7、§8.4、§9.2 仍留有已撤回的「3 条 duplicate 排最前/会注入」；§8.6 的 A3-01 处置仍写「二选一、D11 列 4 点」，与现契约矛盾 | 成立（P1） | 三处改为「最旧 id 1/3/4、在 FTS 内但不在注入窗口」；§8.6 的 A3-01 处置改为「唯一写入函数（触发器仅可选实现）、D11 白名单 4 INSERT + 8 UPDATE」 |
| A5-04 | D9 验收混面：`interruptNote` 只输出「上一轮只念到 X 秒」纯文本、无字段；`played_ms/cut` 在 `:2375` 的 JSON 响应里；且无断言覆盖新字段进 `/interrupt` 响应 | 成立（低） | D9 验收拆成策略面/响应面/注入面三条；明确「不要把 interruptNote 含 played_ms 写成断言」 |

**另修**：§4 项目表 12 与 13 之间的多余空行已删（A5 列为不计条目的排版问题，顺手修正）。

### 8.9 R8 · A6 收敛确认发现与处置（2 条，全部成立并已修）

> A6 原文：`docs/review/adv-2026-12-17-A6.md`。A6 同时确认：D2/D11 的 4 INSERT + 8 UPDATE 清单与 grep 完全一致（§2.3/D2/D11/§8.8 四处统一）；D6 的 `created_at` 链路属实；D9 三个面属实且 `/state` 路由确不存在；A5-02/03/04 已完全落；§10 类型计数 5/5/5、活库 25/15/22+3、src 19 模块 8825 行等数字均对上。

| 编号 | 发现 | 判定 | 处置 |
| --- | --- | --- | --- |
| A6-01 | §10 #15 与 §8.6 A3-03 仍写「保留原始 `occurred_at`（已写入 D6）」，但代码 0 处有该字段，且 D6 已明写「沿用已有 `created_at`（无需新增 `occurred_at`）」 | 成立（P1） | §10 #15 改为「沿用已有 `created_at`」；§8.6 的 A3-03 行注明后续 A5-01/A6-02 已修正 |
| A6-02 | D6③ 未定义复用 `created_at` 的表示与时区：outbox 是 ISO UTC 毫秒、`documents.created_at` 是本地 `YYYY-MM-DD HH:MM:SS`、`metadata.create_time` 是 epoch 秒；「都等于原始 created_at」不可判定；若把 ISO 直接写进 `created_at`，`memory_recall.py:267` 的 strptime 失败 → age=0 → recency=1.0，静默击穿 D1 | 成立（P1） | D6 写死三处表示换算（ISO UTC → 本地格式 → epoch 秒）；代价补两处字段；验收改为「三处表示同一时刻（误差 <1s）且 age 解析成功」，并加「ISO 原样写入时断言必须能抓住」的负控 |

### 8.10 R9 · A7 收敛确认：0 条成立，迭代收敛

> A7 原文：`docs/review/adv-2026-12-17-A7.md`。A7 按三条判据（是否改变设计决策/改法、是否改变验收断言的可执行性、事实是否与仓库证据相反）做定向核对，结论为 **0 条成立且有价值的改进点**。

A7 定向核对结果：
- A6-01/A6-02 两条修复已落到 D6 与 §10 #15（`occurred_at` 在正文只作「无需新增」的说明，其余为历史记录）；
- 三处时间换算自洽：outbox ISO UTC → `documents.created_at` 本地 `YYYY-MM-DD HH:MM:SS`（活库 25 行全是该格式）→ `metadata.create_time` epoch 秒（25/25 为 real），与 `memory_recall.py:267/291` 的解析和失败模式一致；
- D1–D17 改法与验收自洽（D2↔D11 不重复断言、D6↔D1 时间语义闭合、D9 三面拆分）；17 = 6+7+4；§10 类型计数 5 未核实 / 5 假设 / 5 风险（另 1 条 `[观察]`）；抽验 14 处行号全部命中，前六轮修复无回退。

**收敛判定**：从 A1 到 A7，每轮都按「成立且必须改 / 成立但不值得现在改 / 不成立」分流，成立项逐条落盘并反向抽查；到 A7 一轮不再出现成立且有价值的改进点。**迭代于 2026-12-17 收敛，本文即最新版设计文档。**

**A7 记录但不计入的观察（判据外）**：① 文首原写「经两轮」已随本节更新为 A1–A7 七轮；② §11.1 索引原仅列 A1/A2，现已补 A3–A7；③ D6「不过期」的措辞张力（held 条目上限告警已覆盖）；④ `/api/turn` 续投会在 `standalone_webchat.py:583-600` 把接触/评价时间写成现在（有界窗口内，不影响验收）——留作 §10 #16。

## 9. 最终结论

### 9.1 调研本身给出的结论

1. **25 个 GitHub 仓库、四个视角，没有一个能直接搬。** 每个都有明确的「不可照搬」技术前提（glTF vs moc3、Convex/Redis 后端、云端托管、1B 参数模型、子进程沙箱），这不是筛选不严，而是「本地优先 + 单机 + CPU-only + 25 行记忆库 + 单写者」这组约束本身很窄。
2. **最有价值的东西往往在已经在用的依赖里。** `pixi-live2d-display` 的 `MotionPriority`/`FocusController`/`preserveExpressionOnMotion` 三个机制，Lysmor 全都在绕开——其中「默认 priority=3 等于 FORCE」是本次最便宜、最确定的一处修复。
3. **外部项目回答不了「一个身体一个声音」。** 25 个项目里没有任何一个对「谁能生成角色的话」设有可执行门禁；这既是 Lysmor 的自定义契约，也意味着这条契约的代价（评测不能开第二张嘴）必须自己承担。
4. **有些「缺陷」其实是指控对象错了。** 初稿说插件召回按 id 倒序是错的——但 v2 早已把语义召回划给鱼脑、插件只取最近 N；真正错的是鱼脑把线性公式实现成了乘性半衰期 5.8 天。对抗性审查在这条上救了整份文档。

### 9.2 设计上真正要改的（按优先级）

| 优先级 | 动作 | 一句话理由 |
| --- | --- | --- |
| P0-1 | D1 鱼脑召回公式改回线性、半衰期 30 天、重要承诺两阶段保底 | 现状在数学上排除了三周以上的记忆 |
| P0-2 | D2 统一写入函数（4 INSERT + 8 UPDATE）+ FTS 同步 + `status='active'` 过滤 + 一致性断言 | 最新 10 条 active 不在索引；索引从未有维护者 |
| P0-3 | D3 信念证据（复用 `evidence[{mem_id,quote}]`）+ 特征历史 | 字段已预留但从未写入，`persona_guard` 已在读 |
| P0-4 | D4 动作优先级显式映射、默认 NORMAL、`accepted/rejected` 可见 | 默认值 3 = FORCE，每次动作都打断当前动作 |
| P0-5 | D5 视频页先加 `beforeModelUpdate` 钩子，再谈声明式覆盖 | 删 600ms 会让表情一帧就丢 |
| P0-6 | D6 补 `engines.dsh`；协议不匹配时暂存 + 告警 | 宿主会拒载，但我们没给依据；只读会失声 |
| P1 | D7 自检三态、D8 面级启动、D9 打断三态 + 播放计量、D10 首音打点、D11 写者边界、D12 人格备份、D13 评测最小版 | 观测与可恢复性 |
| P2 | D14 删除诚实性、D15 复核队列、D16 端点两层（条件项）、D17 不可引用记忆 | 未来契约与伦理边界 |

### 9.3 一句话结论

**这轮调研没有让 Lysmor 变成另一个项目，而是把「她已经宣称自己有的性质」变成了真的：** 「记得住」变成一条可以被测试的公式与索引一致性；「人设可信」变成带证据的信念与可备份的人格文件；「能被打断」变成三态策略与可测量的播放位置；「不瞎升级」变成宿主门禁与暂存队列。**外部项目提供的是校准，不是路线。**

## 10. 剩余假设与风险

| # | 类型 | 内容 | 影响 | 如何消除 |
| --- | --- | --- | --- | --- |
| 1 | `[未核实]` | MiMo 是否返回 incremental partial、流式 TTS 首音延迟多少 | 决定 D16 两层端点能否启用、D10 能否宣称流式 | 写 20 行探针测 partial 首字与 `first_audio_ms`；阈值不达标就停在单层 |
| 2 | `[假设]` | 浏览器 `echoCancellation` 在常见外放设备上够用；3s 热身能覆盖 AEC 收敛 | 不够时出现自激打断 | 通话中统计「1s 内打断 ≥3 次」触发严格半双工；D9 的测量字段可复用 |
| 3 | `[未核实]` | 视频页模型 `/static/live2d/companion_full/model3.json` 不在仓库，参数面未知 | D5 的 override 字段无法在 CI 验证 | 部署机人工验收；把模型来源补进 `NOTICE` 与部署文档 |
| 4 | `[假设]` | 6 个情绪状态的 override 值可以人工标定一次 | 标错会让表情比没有更糟 | D5 的正交断言 + 全局开关默认保守；一次 10s 波形人工确认 |
| 5 | `[假设]` | 线性公式 + 30 天半衰期是「她应该记住多久」的正确答案 | 这是产品判断，不是技术事实 | 用她自己 3 个月的真实记忆做 A/B：旧承诺召回率 vs 噪音率 |
| 6 | `[风险]` | 三侧半升级（Python 鱼脑 / Node 插件 / 浏览器 bundle）无兼容矩阵；`dsh.client.immediately:true` 可能让 bundle 先更新 | 字段/协议不一致时出现难复现的错 | 每次发布记录三侧版本；协议不匹配走 D6 的 held 队列；bundle 内做能力探测 |
| 7 | `[假设]` | 25 条记忆规模会保持很久 | 若快速增长，D2 的 FTS 重建与 `LIKE` 兜底会先失效 | 记忆 >500 条时重启 D2 的索引策略 + 评估向量方案（§6.10） |
| 8 | `[风险]` | 人格文件虽纳入备份（D12），但备份轮换期内的「忘记」仍留有副本 | 用户信任 | D14 的诚实文案 + 备份到期清理策略；产品说明写清保留窗口 |
| 9 | `[未核实]` | DSH 宿主是否 catch 插件 factory 注册期异常 | 一个面 throw 可能仍影响全插件 | 读宿主插件 factory 异常处理，或直接用 D8 的逐面 try/catch 兜住 |
| 10 | `[假设]` | 反思/复盘任务能在生成信念时拿到当期 `mem_id` 与 `quote` | D3 的证据链可能仍为空 | 在反思任务的输入里显式带命中列表；写入校验会立刻暴露失败 |
| 11 | `[风险]` | 本轮两个审查员本身也是模型，可能有共同盲区 | 遗漏同类问题 | 已用「我方独立核验」补了 10 条事实；剩余风险靠真实使用暴露 |
| 12 | `[未核实]` | 25 个项目的 star/最后 push 只用于判断停更，未评估生态健康 | 选型权重 | 本项目没有引入其中任何一个作为运行时依赖，故不构成风险 |
| 13 | `[未核实]` | D1 只改鱼脑召回路径；注入还有插件 `readMemoryContext`（`id DESC` 取 8 渲染 5）这条路，老承诺能否进系统段取决于写入顺序 | D1 落地后「记得三个月前承诺」仍可能只在每步 `/api/recall` 路径生效 | D1 落地后用真实库做端到端验证；若需要改动注入候选集，再单独评审，不在本轮扩大范围 |
| 14 | `[风险]` | `engines.dsh` 若写上界，与宿主自动更新（`app-update.yml` 存在）耦合，下一次宿主升级会整体拒载 | 她直接消失 | 不写上界（已写入 D6）；升级时人工确认兼容性后再收紧 |
| 15 | `[风险]` | held 队列续投若用 now 重写 `created_at`，会把三个月前的轮次写成「刚刚发生」；三处时间表示不同（ISO UTC / 本地 `YYYY-MM-DD HH:MM:SS` / epoch 秒），格式写错会让 `memory_recall.py:267` 的 strptime 失败 → age=0 → recency=1.0 | 时间语义与召回权重被静默击穿 | 续投沿用已有 `created_at`（无需 `occurred_at`），写入时换算成与活库同形的本地格式与 epoch（见 D6），验收断言三处表示同一时刻且解析成功 |
| 16 | `[观察]` | `/api/turn` 续投时 `standalone_webchat.py:583-600` 会把接触/评价时间写成现在（有界窗口内） | 仅影响「今天陪得好不好」的边界统计，不影响验收 | 与 D6 的 created_at 修正一并处理，或记为已知边界 |

## 11. 附录

### 11.1 证据索引（原始调研文件）

| 文件 | 大小 | 项目数 | 关键未核实项 |
| --- | --- | --- | --- |
| `docs/research/ext-2026-12-17/01-persona.md` | 45,192 B | 6 | sotopia 注入路径、ai-town 对话 prompt、three-vrm VRM 0.x、persona-loop `scripts/` 阈值实现 |
| `docs/research/ext-2026-12-17/02-memory.md` | 18,592 B | 6 | langmem 长期记忆模块（main 分支未找到）、sqlite-vec C 实现、memU 0024/0025 为 Proposed |
| `docs/research/ext-2026-12-17/03-realtime.md` | 30,950 B | 8 | TEN `property.json` 抓取失败、Kokoro/Smart Turn/lipsync-2d 的延迟与 benchmark 均为 README 声称 |
| `docs/research/ext-2026-12-17/04-host.md` | 18,183 B | 5 | koishi 抓取失败未采用、DSH 插件 factory 异常处理未读 |
| `docs/review/adv-2026-12-17-A1.md` | 45,497 B | — | 27 条发现，本文处置 14 条（其余低影响/未逐条核验） |
| `docs/review/adv-2026-12-17-A2.md` | 35,253 B | — | 15 条发现，本文处置 8 条 |
| `docs/review/adv-2026-12-17-A3.md` | 19,343 B | — | 4 条成立，全部修（§8.6） |
| `docs/review/adv-2026-12-17-A4.md` | 18,760 B | — | 6 条成立，全部修（§8.7） |
| `docs/review/adv-2026-12-17-A5.md` | 17,556 B | — | 4 条成立，全部修（§8.8） |
| `docs/review/adv-2026-12-17-A6.md` | 11,491 B | — | 2 条成立，全部修（§8.9） |
| `docs/review/adv-2026-12-17-A7.md` | 7,143 B | — | 收敛确认：0 条（§8.10） |

### 11.2 本轮实测命令（可复现）

```bash
# 代码规模
wc -l dsh-plugin/lysmor-companion/src/*.js
# 记忆库事实（Node 22 的 node:sqlite 只读）
node -e "const {DatabaseSync}=require('node:sqlite');const db=new DatabaseSync('data/livingmemory/livingmemory.db',{readOnly:true});console.log(db.prepare('select count(*) c,min(id) a,max(id) b from documents').all())"
# 关键行
sed -n '156p' dsh-plugin/lysmor-companion/src/live2d.js
sed -n '2034p;2042p' dsh-plugin/lysmor-companion/src/client.js
sed -n '249,300p' runtime/fish_runtime/lifekernel/memory_recall.py
grep -n 'setInterval' code/video/static/live2d/moodface.js
grep -rn 'engines' dsh-plugin/lysmor-companion/package.json
grep -rn 'persona' code/tools/make_backup.py
```

### 11.3 术语与编号

| 编号 | 含义 |
| --- | --- |
| W1/W2/W3 | 允许产生「她的话」的三个调用点（宿主主轮 / cue→followup / 工具输出） |
| M0/M1/M2 | 记忆分层（普通 / 承诺与边界 / 派生），v2 定义；生产中目前只有 M2 |
| B1–B9 | 本轮实测的现存缺陷编号 |
| D1–D17 | 设计增量编号 |
| C1–C12 | 跨项目结论编号 |
| A1/A2/A3 | 对抗性审查员编号 |

### 11.4 与既有文档的关系

- 本文**不替代** `design-final-architecture-2026-12-16.md`：v2 仍是结构与契约的基准，本文是它的增补与修正（§7 逐条列出）。
- 本文**依赖** v2 的术语（L1/L2/L3、tier、cue、outbox、单脑契约），但所有引用的 v2 说法都在 §7 里带行号或章节核对过。
- 合并顺序：先把 §7 的修正合进 v2，再把 D1–D6 作为 P0 插入 v2 §8，最后把 §8 的审查记录并入 v2 §6。

