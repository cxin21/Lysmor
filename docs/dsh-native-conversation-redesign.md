# Lysmor × DSH：原生会话深度融合设计与迁移（R4）
> **文档状态：superseded（被取代，非当前规范）** · 当前有效设计见 [DESIGN-INDEX.md](DESIGN-INDEX.md)；当前 canonical 见 design-v3-research-driven-2026-12-17.md 与 v4 文档

> 目的：回答「原项目的对话到底怎么实现的（不只是调 API）」，并参照 `@michengai/dsh-pua` 的挂载范式，把她的对话迁到 **DSH 原生会话**，插件不再提供第二个聊天入口。
> 证据口径：所有行号均为本轮实读源码（2026-12-15，工作区分支 `fix/minimal-verify-repairs`）。

## 0. 结论先行

1. 原项目的「对话」= **七层提示词装配 + 一次 LLM 调用 + 一套输出后处理**；调 API 只是其中第 6 步。
2. 情绪不需要模型「猜」：`life_state.json`（169 字段）先被 `mood_prompt_core._prompt()` 翻译成**语气/身体/表现约束**，再进 system。
3. 记忆不是「最近 N 条」：`_recall()` 按**当前这句话**做 FTS 打分召回，弱召回时用 LLM 改写关键词二次召回，并把结果拼进 **user 轮**（不是 system）。
4. 现行插件只搬了「人格卡 + 状态摘要」，把最关键的**情绪语气约束、按句召回、危机接住、称呼覆盖、输出格式**全漏了；同时工作台自带输入框 → 出现**第二个对话入口**，与「DSH 是大脑」相抵。
5. dsh-pua 给出的正确挂载是：`ctx.systemPrompt.section({text:({agent})=>…})` 做**按会话动态系统提示词**，`ctx.on('agent/pre-step')` 做**每步尾部注入**，`session.append('user/message', …)` 做**会话内可见记录**；这正是她该走的路径。

## 1. 原项目对话实现全景（file:line）

### 1.1 一轮对话的完整流水线（`runtime/fish_runtime/lifekernel/standalone_webchat.py`）

```
POST /api/send (do_POST:1200)
  ├─ _bridge.gate(self)                      # BR-130 门控（bridge_api.py:58）
  ├─ 多模态入：image_b64 → _describe_image/_taste_image (1252-1270)
  ├─ 「看看我」→ 摄像头 8801/look (1271-1287)；「看屏幕」→ _screen_note (1289-1292)
  ├─ 文本尝味 _taste_text (1288-1291)
  ├─ 短路意图（不调 LLM）：_memfix 记忆纠错 (1293-1312) / _add_reminder 提醒 (1313-1335) / _draw_idea 出画 (1336-1357)
  └─ 正常轮：_stream_reply(user_text) 流式生成 (1358-1389)
        → _clean(acc) 清洗 → 空内容判失败不落库 (1361-1374)
        → _save_turn(text, reply) 落 standalone_chat.db (1372)
        → _sticker(reply) 贴图帧 (1373) → _voice(reply) 语音帧 (1374)
        → push({done:true,text:reply})
```

帧协议：`{"t":增量}`、`{"img":贴图}`、`{"voice":base64}`、`{"art":路径}`、`{"error":…}`、`{"done":true,"text":全文}`（1358-1389）。

### 1.2 七层提示词装配（核心，`_reply` 369-417 / `_stream_reply` 418-476）

| 层 | 内容 | 证据 |
|---|---|---|
| L1 身份锚 | `state/persona/identity_anchor.txt` 全文，置于 system 最前 | `chat_context.py:58-68`；`standalone_webchat.py:370-372` |
| L2 情绪/生理语气 | `build_prompt(STATE)` → `mood_prompt_core._prompt()` 生成的整段「神经状态/身体/表现」 | `standalone_prompt.py:36-53`；`mood_prompt_core.py:813-1249` |
| L3 称呼覆盖 | 身份里写的称呼压过提示词中「爸爸/老爸」旧默认，作为最高优先 | `standalone_webchat.py:352-367` |
| L4 活动上下文 | 电脑活动/最近对话（video_recent.json / qq_recent.json，6 小时内） | `standalone_webchat.py:737-772` |
| L5 输出格式 | 每条≤30 字、1~3 条、不用句号/标题/分点、不复述生理数值 | `standalone_webchat.py:389-396` |
| L6 记忆召回 | `_recall(text)` 结果拼进**用户消息**尾部（带「只作参考、别逐条复述」约束） | `standalone_webchat.py:397-404`、`307-347` |
| L7 历史 | `standalone_chat.db` 最近 8 条 user/assistant | `chat_context.py:12-24` |

`messages = [ {role:system, content: L1+L2+L3+L4+L5} ] + history(8) + [ {role:user, content: text+L6} ]`（`standalone_webchat.py:406-412`）。

### 1.3 情绪注入到底装了什么（`mood_prompt_core._prompt` 813-1249）

输入是 `life_state.json`（实测 169 字段）。渲染出的 system 片段包括：

- **PAD 三轴 + 标签**：「愉悦 +0.58 / 唤醒 0.55 / 掌控 …」+ 标签串，明确要求「只影响语气，不要复述数值」。
- **五递质叙事**：多巴胺/催产素/皮质醇/血清素/去甲肾上腺素 → 「想要/亲近/压力/稳定/警觉」的等级词（`level()` 839-841）。
- **身体感受**：神经-体液轴（交感 vs 副交感）、褪黑素、血糖、内啡肽、血管加压素（886-916）；缺觉/发烧/免疫/疼痛/经期/消化/憋尿（917-1140）。
- **内稳态与创伤**：执念 obsession、梦境 dream_residue、旧伤 scar、绷紧 homeostasis（950-976）。
- **情绪细节**：恐惧/担心/死亡焦虑/怒气/怨气（1096-1120）；闪回 flashback、对爸爸的信任模型 dad_model、基准性格 trait_*（1013-1040）。
- **表现约束 style[]**：按情绪+能量生成「这次发几条/能不能带脾气/能不能撒娇/别写得比身体精神」等硬约束（845-885、1073-1079）。
- **颜文字池**：按情绪从 9 组里随机挑 5 个，要求 0~2 个且不重复（978-1012）。
- **时间锚**：当前时间+星期，要求用记忆时间核对「昨天/今天」，不许顺着改口（999-1009）。
- **家与房间**：她在大平层哪个房间、在做什么（`_house_view`，1183-1210）。

> 这段是「她此刻是谁」的全部依据。**现行插件完全没有搬**：`life.js` 只渲染数值摘要（`renderLifeDigest`），模型得自己从数字猜语气。

### 1.4 记忆召回（不是最近 N 条）

- 检索：`HybridMemoryProvider.recall()`（`memory_recall.py:179-190`）对 `livingmemory.db` 做 FTS/子串通道打分。
- 问句切词：`query_terms()`（38-95）去掉「怎么样/吗/呢」等问句噪声，切 4/3/2 字 n-gram，按段轮转取词——因为中文 FTS 不切词，整句几乎匹配不到。
- 弱召回二次召回：`_recall_expand_terms()` = 确定性口语别名表（`_RECALL_ALIASES` 246-268）+ LLM 改写（`_llm_keywords` 202-243，25s 超时，失败静默）。
- 合并策略（`_recall` 307-347）：原句最高分（含并列，最多 2 条）**固定在前**，其余空位由「原句低分 + 改写词结果」按分补齐；噪声地板 0.02，最低分 0.4。
- 去重与限量：默认 3 条，拼进 user 轮（397-404）。

### 1.5 输出后处理与写回

| 环节 | 行为 | 证据 |
|---|---|---|
| 清洗 | `vendor/fish_clean.py`；缺失时降级为「只去零宽字符/多空行」，不改语义 | `standalone_webchat.py:79-100` |
| 防哑巴 | 回复无字母/数字/汉字（只有「……」）→ 不写 assistant 行，避免带坏后续 | `_has_words` 170-181、`_save_turn` 183-200 |
| 落库 | 写入 `data/lifekernel/state/standalone_chat.db`，并投递 kernel 事件队列 | 183-200、166-168 |
| 贴图 | 从附件目录按回复哈希选一张，作为 `img` 帧 | 982-996 |
| 语音 | edge-tts/piper 合成，去括号动作与 emoji 后朗读，失败不影响正文 | 995-1012 |
| 记忆写入 | **聊天侧不写记忆**（`main()` 声明 `writes_memory: False`，1389-1397）；全仓唯一写 `documents` 的是 `code/tools/persona_guard.py:249` | 实测 grep |

### 1.6 主动性（真正的「不等你说话她也会说」）

`_proactive_loop()`（641-700）30s 一拍：心跳 `pro_tick` → `initiative_engine` 决策 → `behavior_arbiter` 选择（可 `stay_silent`）→ 表达走 `_reply(context_mode=True)`（内感受放 system，不伪造用户消息）→ `_push_append` 写 push 队列 → `_outcome_mark_pending` 记账。

### 1.7 实测现状数据

| 项 | 实测值 |
|---|---|
| `life_state.json` 字段数 | 169 |
| `livingmemory.db` 文档数 | 15（图谱 nodes/edges/atoms = 0） |
| `standalone_chat.db` 今日轮次 | 36（user 19 / assistant 17） |
| 鱼脑 HTTP 端点 | health/system-alert/push/doodles/screen/proactive-status/today-summary/draw/send |

## 2. dsh-pua 的原生挂载范式（参照实现）

`C:/Users/Administrator/.dsh/profiles/desktop/node_modules/@michengai/dsh-pua`

| 机制 | 写法 | 证据 |
|---|---|---|
| 依赖声明 | `export const inject = ['commands','systemPrompt']` | `lib/index.js:22` |
| 按会话动态系统提示词 | `ctx.systemPrompt.section({ name, order:120, text: ({agent}) => 按 agent.session 现算 })` | `lib/index.js:40-59` |
| 每步注入 | `ctx.on('agent/pre-step', async ({agent}, next) => …)` | `lib/runtime.js:108` |
| 轮次结束 | `ctx.on('agent/turn-stopping', …)` | `lib/runtime.js:267` |
| 会话生命周期/事件 | `agent/created`、`session/event`、`agent/disposed` | `lib/runtime.js:316-326` |
| 会话内可见记录 | `session.append('user/message', pluginMessage(...), {surfaceOp:'append'})` | `lib/runtime.js:436-462` |
| 命令 | `ctx.commands.register({ name, description, handler })` | `lib/index.js:61-77` |
| 客户端 | `dsh.client.inject` 声明依赖的 UI 包，`__ModuleLoader__.load({id:<包名>, factory})` | `package.json` dsh.client；`dist/client.js:1-5` |

**关键差异（本轮已实测踩到）**：客户端模块 id 必须用**包名**（`deck-autopilot`），不能用 `<包名>/client`。宿主会把同一 bundle 同时放进聚合批次与独立条目；用 `/client` 作 id 与宿主自动注册键冲突，报 `duplicate factory registration`，整个客户端不初始化（工作台在界面上彻底不出现）。本轮已修：`src/client.js` id 改为 `dsh-lysmor-companion`，实测 `[data-lysmor-open]` 由 0 → 1。

## 3. 差距矩阵：原项目 vs 现行插件注入

| 能力 | 原实现 | 现行插件 | 结论 |
|---|---|---|---|
| 身份锚 identity_anchor | system 最前 | `persona.js` 五身份文件 → section | ✅ 已覆盖 |
| 情绪/生理语气约束 | `build_prompt` 整段 | 仅 `life.js` 数值摘要 | ❌ **最大缺口** |
| 称呼覆盖 | `_address_override` | 无 | ❌ |
| 按句记忆召回 | `_recall` 打分+改写 | 固定「最近文档摘要」 | ❌ |
| 危机接住 | `_crisis_note`（已定义，**未被调用**） | 无 | ❌ 两头都缺 |
| 输出格式约束 | 每条≤30 字/1~3 条 | 无（答成长文） | ❌ |
| 时间锚 | 显式注入 | 无 | ❌ |
| 活动上下文 | `_activity_context` | 无 | ❌ |
| 多模态入 | 图/尝味/摄像头/屏幕 | 无 | ❌ |
| 短路意图 | 纠错/提醒/出画 | 无 | ❌ |
| 贴图/语音 | `img`/`voice` 帧 | 无 | ❌（DSH 会话内暂不可表达） |
| 主动性表达 | `_proactive_loop` → push | 仅 push 展示 | ⚠️ 半覆盖 |
| 对话落库 | `_save_turn` | 明确不写（USAGE_RULES 第 4 条） | ⚠️ today/proactive 会变瞎 |
| 第二对话入口 | 无（唯一 HTML 聊天） | **工作台自带输入框** `/chat/send` | ❌ 与「DSH 是大脑」冲突 |

工作台第二入口证据：`src/client.js:19-20`（API.chatSend）、`src/client.js:1382`（textarea「对她说一句话…」+ 发送）、`src/index.js` `/__lysmor-companion/chat/send` 路由。

## 4. 重新设计：DSH 原生会话 + 鱼脑作为状态/提示词源

### 4.1 目标态（一句话）

**对话只有一处：DSH 原生会话。插件不是聊天工具，而是她的「此在」层——把身份、此刻的情绪生理、相关记忆注入每次推理，并把这一轮写回鱼脑；工作台只负责观测与运维。**

### 4.2 三层注入 + 一次写回

```
DSH 原生会话（唯一对话）
  ├─ L1 稳定前缀 systemPrompt.section（按 agent.session 现算，order 110）
  │    = identity_anchor.txt + 人格卡五文件 + 【称呼事实】 + 【输出格式】 + 契约
  ├─ L2 每步易变 agent/pre-step（尾部追加一条 gate 过的 user 消息，指纹去重）
  │    = 【此刻】情绪/身体/表现（鱼脑渲染） + 【相关记忆】按最后一条用户消息召回
  │      + 【活动】 + 【危机接住】 + 【时间锚】
  └─ L3 轮次写回 agent/turn-stopping → POST /api/turn
       = 落 standalone_chat.db + kernel 事件队列（让 today-summary / 主动性不失明）
```

### 4.3 鱼脑新增契约（只读优先，单一实现，避免 JS 重写漂移）

| 端点 | 入参 | 出参 | 说明 |
|---|---|---|---|
| `GET /api/prompt-fragment` | `text`(可选) | `{ok, mood, address, activity, crisis, now}` | `mood` 即 `build_prompt(STATE)` 原文；不调 LLM |
| `POST /api/recall` | `{text, limit, expand}` | `{ok, items:[{text,score}]}` | `expand=0` 走确定性别名（快）；`expand=1` 允许 LLM 改写 |
| `POST /api/turn` | `{user, assistant}` | `{ok, saved}` | 复用 `_save_turn` + `_kernel_notice` |
| 保留 `/api/send` | 原样 | 原样 | 只服务 standalone HTML 聊天，DSH 不再调用 |

> 为什么不在 JS 里重写 `_prompt`：169 字段 × 数十条规则，重写必然与鱼脑漂移；**单一实现放在 Python，DSH 只消费文本**。

### 4.4 插件改造清单

1. `src/bridge.js`：新增 `promptFragment()` / `recallMemories()` / `recordTurn()`（带 2.5s 超时，失败降级为如实说明，不伪造）。
2. `src/section.js`：`USAGE_RULES` 增补【输出格式】（短句、1~3 行、不复述数值）；`buildVolatileText` 接受 `{fragment, recall}` 渲染 L2 全量。
3. `src/index.js`：`agent/pre-step` 里取**最后一条 user 消息文本** → 并发取 prompt-fragment + recall → 注入；`agent/turn-stopping` 写回 `/api/turn`。
4. **删除第二对话入口**：工作台去掉输入框与 `/chat/send`；`/chat/history` 保留只读（供「最近对话」展示）。
5. 输入坞新增「她·开/她·关」绑定开关（原生会话内一键切换），取代必须打 `/lysmor` 的心智负担。
6. 保留 9 个原生观测页签；`会话` 页签只做 DSH 会话列表/新建/绑定，不再承载对话。

### 4.5 验收标准（可执行）

| # | 判据 | 取证方式 |
|---|---|---|
| V1 | 已绑定会话的 system 提示词含 identity_anchor 首行 + 【输出格式】 | 真会话 `session.v4.jsonl.zstd` 里 system 段 grep |
| V2 | 每步 volatile 含「你现在的神经状态」且数值与 `life_state.json` 一致 | 同上 + 文件对照 |
| V3 | volatile 的【相关记忆】随用户问题变化（问 A 与问 B 召回不同） | 两次提问，比对注入文本 |
| V4 | 工作台无输入框、无 `/chat/send`；对话只在 DSH 中央会话区 | DOM 断言 + 路由 404 |
| V5 | 一轮问答后 `standalone_chat.db` 新增 user/assistant 两行，且 `today-summary.turns` +1 | sqlite 查询前后对比 |
| V6 | 未绑定会话零注入（隔离不破） | 未绑定会话 system 段无 Lysmor 片段 |

## 5. 迁移顺序与风险

1. 鱼脑端点（只读）→ 2. 插件 L2 注入 → 3. 写回 → 4. 拆第二入口 → 5. 输入坞绑定开关 → 6. 真会话验收。

风险与对策：
- `agent/pre-step` 每步两次 HTTP → 设 2.5s 超时 + 失败降级；prompt-fragment 不调 LLM，单次 <50ms。
- 写回会让 `today-summary` 口径变化 → 在报告与文档中标注，且只写本地库、不改人格/记忆写入方。
- 注入内容变长 → L1 只放稳定前缀保 KV cache；L2 每步追加一条，指纹去重，不写历史。

---

## 6. R4 落地状态与实测取证（本轮）

### 6.1 已完成（10 项改动，全部已构建）

| # | 改动 | 文件 | 状态 |
|---|---|---|---|
| 1 | 客户端模块 id 用**包名**（原 `<包名>/client` 导致重复注册、按钮不出现） | `src/client.js` | ✅ 0→1 |
| 2 | 鱼脑 `OUTPUT_FORMAT` / `DSH_TURNS` / `_mood_core` / `_crisis_note_for` / `_recall_fast` / `_record_dsh_turn` | `runtime/fish_runtime/lifekernel/standalone_webchat.py` | ✅ |
| 3 | 鱼脑新端点 `GET /api/prompt-fragment`、`POST /api/recall`、`POST /api/turn` | 同上 | ✅ |
| 4 | bridge 新增 `promptFragment` / `recallMemories` / `recordTurn`（2.5s 超时降级） | `src/bridge.js` | ✅ |
| 5 | `renderPromptFragment` / `renderRecall`；`buildVolatileText` 接受 `{fragment, recall}` | `src/section.js` | ✅ |
| 6 | pre-step 取**最后一条真实用户消息**（跳过 plugin 注入与 `<system-reminder>`）→ 并发取 fragment+recall | `src/index.js` | ✅ |
| 7 | `agent/turn-stopping` 写回 `/api/turn`（独立 NDJSON，不入 `standalone_chat.db`） | `src/index.js` | ✅ |
| 8 | `/chat/send` → **410** `movedTo: dsh-native-session`；删除工作台文本输入框 | `src/index.js`、`src/client.js` | ✅ |
| 9 | 输入坞「她·开/她·关」绑定开关（`lysmor-bind`，order 9） | `src/client.js` | ✅ |
| 10 | 注入审计加 `preview`（前 600 字）；测试同步 | `src/index.js`、`tests/*` | ✅ 34/34 |

### 6.2 原项目七层提示词装配（分析结论）

`POST /api/send` → 门控 → 多模态（图/尝味/摄像头/屏幕）→ 短路意图（`_memfix`/`_add_reminder`/`_draw_idea`）→ `_stream_reply` → `_clean` → `_save_turn` → `_sticker`/`_voice` → done 帧。

| 层 | 内容 | 来源 | 插件是否迁移 |
|---|---|---|---|
| L1 | 身份锚 | `identity_anchor.txt`（`chat_context.py:58-68`） | ✅ 稳定前缀 |
| L2 | **情绪/生理语气**（核心） | `build_prompt(STATE)` → `mood_prompt_core._prompt`（813-1249） | ✅ 每步 volatile |
| L3 | 称呼覆盖 | `_address_override`（352-367） | ✅ |
| L4 | 活动上下文（video/qq 近 6h） | `_activity_context`（737-772） | ✅ |
| L5 | 输出格式（≤30 字、1~3 条） | `OUTPUT_FORMAT`（本轮新增常量） | ✅ |
| L6 | 记忆召回拼进 **user 轮** | `_recall`（307-347）、`query_terms`（38-95）、`_RECALL_ALIASES`（246-268）、LLM 改写 `_llm_keywords`（202-243，25s） | ✅ 改为尾部状态（不动 user 轮） |
| L7 | 历史 8 条 | `chat_context.py:12-24` | 由 DSH 原生历史承担 |

> 校验：`life_state.json` 实测 **169 字段**；`_crisis_note`（1250-1262）在原项目里**已定义但从未被调用**（死代码），插件未复用该死码。记忆写入全仓唯一在 `code/tools/persona_guard.py:249`，聊天服务 `writes_memory: False` —— 插件遵守该边界，不写人格/长期记忆。

### 6.3 dsh-pua 挂载范式（参照实现）

`C:/Users/Administrator/.dsh/profiles/desktop/node_modules/@michengai/dsh-pua/lib/index.js`

| 范式点 | dsh-pua 做法 | 本插件用法 |
|---|---|---|
| 依赖注入 | `inject = ['commands','systemPrompt']`（:22） | 同 |
| 稳定前缀 | `ctx.systemPrompt.section({name, order:120, text})`（:40-59） | `order:120`，1309 字 |
| 每步注入 | `ctx.on('agent/pre-step', …)`（runtime.js:108） | 同，992 字 |
| 收尾钩子 | `agent/turn-stopping`（:267） | 写回 `/api/turn` |
| 插件消息 | `session.append('user/message', pluginMessage(...), {surfaceOp:'append'})`（:436-462） | 未用（不改用户轮） |
| 文本提取 | `message.content.filter(b=>b.type==='text').map(b=>b.text).join('\n')`（:19-22） | pre-step 取末条用户文本 |
| 客户端 id | **包名**，不是 `<包名>/client` | 本轮修复点 |

### 6.4 实测取证

**A. 独立测试宿主 `127.0.0.1:55221`（真浏览器 bsk 驱动）**

| 判据 | 实测 |
|---|---|
| 客户端可用 | `[data-lysmor-open]` **0 → 1**；`[data-lysmor-bind]`=1，文案「她·开」 |
| 情绪注入 | `/persona` volatile **2168 字**，含「PAD：愉悦 +0.09 / 唤醒 0.55 / 掌控 +0.46；标签：安心、满足、幸福」+ 五递质 + 身体感受 |
| 称呼覆盖 | 注入含「她对用户的称呼是「阿澈」…不要叫爸爸」 |
| 按句召回 | 「今天面试怎么样了」→ 面试没过 0.252/0.4；「你还在不在呀」→ 在吗 0.6785 / 在呢 0.6713 |
| 行为一致 | 真实回复「在呢，一叫就应 (●´ω｀●) 刚才在房间里画东西，没走远」——房间/画画来自注入的居所状态 |
| 轮次写回 | `data/state/dsh_turns.jsonl`：`user=你还在不在呀 / assistant=在呢，一叫就应… / channel=dsh` |
| 第二入口关闭 | `POST /chat/send` → **410**；工作台 `compose=0 textarea=0` |

**B. 用户真实宿主 `127.0.0.1:52879`（desktop profile）**

| 判据 | 实测 |
|---|---|
| profile 登记 | `package.json` bundles **42 → 43**，含 `dsh-lysmor-companion`，JSON 可解析，备份 `.bak-lysmor-r4` |
| 插件已加载 | `lysmor_*` 工具在本会话可用；`lysmor_health` → 「绿：栈活且主动性活」 |
| Web 路由已注册 | `/__lysmor-companion/rational` → **401**（此前 404），`/persona` → 401 |
| 注入装配 | 临时置 binding 后 `lysmor_persona` → **稳定前缀 1309 字 / 每步易变 992 字**，状态文件按字节还原（`byteIdentical: true`），当前会话仍**未绑定** |

**C. 质量门**

| 项 | 结果 |
|---|---|
| 单测 | **34/34 pass**（原 30 + 4 条 R4 断言） |
| 构建 | `node build.mjs` OK；`node --check` 三个 lib 文件 OK |
| 语法 | `py -3 -m py_compile standalone_webchat.py` OK |

### 6.5 阻塞与遗留

| # | 项 | 现状 | 影响 |
|---|---|---|---|
| B1 | 鱼脑 LLM 代理鉴权 | ~~401 阻塞~~ → **已修（6.7）**：插件路由显式 `auth:'anonymous'` + handler 内本机回环与 Bearer 校验 | 主动性 `_reply`、`_llm_keywords` 已恢复；实测真回复 |
| B2 | `/config` 改写 `llm_config.json` | ~~多宿主互改~~ → **已修（6.7）**：探活 `/health`，原代理存活则不抢占，死亡才自愈；启动时也自愈一次 | 实测两台宿主并存不抢、换端口自动接管 |
| B3 | 贴图/语音表达 | 原 NDJSON `img`/`voice` 帧在 DSH 会话内无对应槽位 | 需走交付物/附件机制，未实现 |
| B4 | 工作台 9 页签 | 本轮只复核「此刻」页 + 相伴页说明卡 | 逐页 UI 复核未做 |

### 6.6 收尾（本轮结束时状态）

| 项 | 状态 |
|---|---|
| 真实宿主 `52879` | 存活，插件已加载（`/rational` 401 = 路由已注册），`/lysmor` 与「她·开」可用 |
| 临时测试宿主 `55221` | 已关闭（PID 39044 强制结束，端口确认 closed） |
| bsk daemon `52800` | 已停（`bsk session stop --all`） |
| `runtime/fish_runtime/llm_config.json` | `api_base` 由 55221 改为 **52879**（原来指向已关闭的临时宿主） |
| 本会话 binding | **未绑定**（探针写入后按字节还原，`byteIdentical: true`） |

> 遗留可选清理：`~/.dsh/lysmor-companion/session-state.json` 里仍有若干早前测试会话为 `bound: true`（如 `session-50d58b38…`、`session-ba9c4f4f…`）；这些会话若被重新打开会自动注入，按需解绑即可。

### 6.7 B1 / B2 修复记录（在真宿主源码取证后推翻旧结论）

#### 6.7.1 旧结论错在哪

上一版把 B1 归因为「宿主鉴权在插件路由之前，不动宿主源码就绕不过」。**这个归因是错的。** 复核 `dsh-host-webserver/src/index.ts` 后的事实：

| 事实 | 源码位置 | 说明 |
|---|---|---|
| 路由可自带鉴权策略 | `WebRoute.auth?: WebAuthenticationRule`（:124） | 每条路由自己声明，不是全局一刀切 |
| 默认策略 | `auth` 缺省 = `required` | 插件当初没声明，才被 401 拦 |
| 允许匿名的策略 | `WebAuthPolicy = 'anonymous' '|' 'required' '|' 'deny'`（:100 附近） | `anonymous` 明确允许无 Peer 访问 |
| 策略也可为函数 | `WebAuthenticationRule = WebAuthPolicy '|' ((req: WebAuthRequest) => WebAuthPolicy)` | 可按请求特征（headers/url/transport）决定 |

> 桌面端用户从来没输入过 token 也没有 token 可输 —— 401 与 token 无关，纯粹是「插件路由没声明 auth、宿主按默认 required 拒绝」。

#### 6.7.2 B1 修法（不动宿主源码）

`src/index.js` 的 LLM 代理路由：

```js
webCtx.webServer.register({
  kind: 'exact', path: '/__lysmor-companion/llm/v1/chat/completions',
  auth: 'anonymous',                       // 放行宿主闸门
  handler: async (req, res) => {
    if (!llmCallerAllowed(req)) { fail(403, '仅允许本机回环且带 Bearer ' + LLM_PROXY_KEY + ' 的调用'); return }
    // …原有 llm.stream() 翻译逻辑不变
  },
})
```

`llmCallerAllowed(req)` 两道自证（防「声明匿名 = 对本机任何进程敞开」）：

1. 来源必须是本机回环：`::1` / `::ffff:127.0.0.1` / `127.*`；
2. 必须带 `Authorization: Bearer dsh-host-local` —— 与写进鱼脑 `llm_config.json` 的 `key` 同源。

另加只读探活路由 `GET /__lysmor-companion/llm/v1/health`（同样 anonymous + 同一把钥），返回 `{ok, service, pid, port, llm}`，供 B2 判活。

#### 6.7.3 B2 修法（多宿主不再互抢）

| 触发点 | 行为 |
|---|---|
| 宿主启动（新增） | 等监听器拿到端口后静默对齐一次：原 `api_base` 指向的代理**已死**才接管 |
| 打开「配置」页（GET /config） | 同上；原代理**仍存活**则返回 `reason: 'other-host-alive'`，一个字节都不改 |
| 保存模型配置（POST /config） | 显式写入当前宿主（用户主动行为，语义不变） |

判活不是拍脑袋，是真的打一次 `GET {api_base}/health`（800ms 超时）并校验 `service === 'lysmor-companion'`：端口开着但不是本插件、或本插件但 `llm` 不可用，都不算「活着」。

#### 6.7.4 实测证据

| # | 判据 | 命令/操作 | 实测结果 |
|---|---|---|---|
| 1 | 匿名策略生效（不再 401） | 新宿主 `:55221` 无鉴权 `GET /llm/v1/health` | **403**（是我们自己的回环+key 闸门，不是宿主 401） |
| 2 | 带 key 可用 | `curl -H 'Authorization: Bearer dsh-host-local' /llm/v1/health` | **200** `{"ok":true,"service":"lysmor-companion","pid":78768,"port":55221,"llm":true}` |
| 3 | 无 key 打 chat 被拒 | `POST /llm/v1/chat/completions`（无 key） | **403** |
| 4 | 鱼脑真回复（修复前此处是 `HTTP Error 401: Unauthorized`） | `POST fish:8791/api/send {"text":"你还在不在呀"}` | `{"done":true,"text":"在的呀\n我刚在画画，分了会儿神 (｡･ω･｡)ﾉ♡"}` |
| 5 | 启动自愈接管死指针 | 鱼脑原指 52879（老代码无 /health）→ 起 55221 宿主，不打开配置页 | `api_base` 自动变为 `...55221/__lysmor-companion/llm/v1` |
| 6 | 自愈后仍能对话 | 同 #4 再发 `你在干嘛呢` | `{"done":true,"text":"在自己房间画画呢\n画到一半手就停了\n本来想画完再去叫你的"}` |
| 7 | **不抢占**（B2 关键） | 55221 存活时再起 55223，等启动完成 | `api_base` 仍是 55221；两台 `/health` 都 200 |
| 8 | 单测 | `node --test tests/*.test.mjs` | **39/39 pass**（原 37 + B1 静态断言 + B2 探活/不抢占断言） |

> 收尾：两台测试宿主 55221 / 55223 已关闭（端口确认 closed）；`llm_config.api_base` 已恢复指向正式宿主 `52879`；临时 asar 探针文件已删。

> 生效条件：桌面宿主 `52879` 当前跑的是**旧 lib**，重启一次 DSH 才加载本次修复；重启后启动自愈会自动对齐 `llm_config`，无需手动改配置。

---

## 7. 「她为什么不主动发消息」根因诊断（2026-12-15 夜，实测）

### 7.1 结论：是两个独立的问题，且第一个更致命

| 层 | 现状 | 证据 |
|---|---|---|
| ① 想不想发 | **永远不发**：每轮都被判 `state_stale` | `engine_decision` → `{"allow": false, "reason": "state_stale"}`；`state_age_sec = 101183`（≈28 小时） |
| ② 发了怎么到你手上 | **到不了**：只会进 push 队列 + 看板缓存 + 宿主日志 | poller（`src/index.js:1702`）只做 `safeLog` 与 `cache.push.unshift`，**无任何 session 投递代码** |

### 7.2 为什么状态会僵死（真正的根因）

| 步骤 | 事实 | 证据 |
|---|---|---|
| 1 | 原项目里推进 `life_state.last_update` 的是 AstrBot/QQ 那套外部插件 | `git log -S last_update` → `astrbot_plugin_companion_mood/main.py`、`code/tools/fix_hunger.py` |
| 2 | `v0.6.0 standalone` 迁移把 AstrBot/QQ 整体删除 | 提交 `6a5be25 "v0.6.0 standalone: remove AstrBot/QQ, add standalone webchat"` |
| 3 | 迁移后**没有任何运行时组件写 `last_update`**，全仓唯一写手是种子 | `grep -rn last_update`：仅 `fish_seed.py:182` 写入；`houseviz`/`lifeviz`/`hub`/`standalone_webchat` 全是读 |
| 4 | 旧 houseviz 的 2 秒 tick 曾因 `KeyError: dining` 崩掉，日志留 967 条 | `.logs/houseviz.log`：`[house] tick failed: 'dining'` × 967 + 末行 `^C` |
| 5 | 即使 houseviz 现在活着（8007 → 200），它也只**读** life_state 做展示 | `code/houseviz/server.py:449` |
| 6 | `metabolism_budget.py` 是「开源参考层，不默认接入 runtime」 | 文件头注释原文 |

实测对照：12 秒内 `last_update` 与文件 mtime 完全不变 → 现在确实没有任何东西在推进它。

### 7.3 判据（`initiative_chat_policy.decide`，按顺序第一道就否）

| 顺序 | 条件 | 当前状态 |
|---|---|---|
| 1 | `state_age_sec > 300` → `state_stale` | ❌ **卡在这里**（101183 秒） |
| 2 | `drives.asleep` → `asleep` | 未到 |
| 3 | 23:00–08:00 静默 | 未到 |
| 4 | 当日 ≥ 4 条 | 0 条 |
| 5 | 距上次主动 < 1800 秒 | `last_at` 为 null |
| 6 | 用户 300 秒内说过话 | — |
| 7 | `potential_action` 为假 → `below_action_threshold` | **`False`**，即使状态新鲜也会卡这 |
| 8 | 意图不在 `{continue_topic, seek_connection}` | `chosen_intent: null` |

### 7.4 三条修法（按代价从低到高）

| 方案 | 做法 | 代价 | 风险 |
|---|---|---|---|
| A. 补生理推进器 | 在 standalone runtime 内起一个真实代谢 tick（能量/水/睡眠按小时衰减，进食/睡觉回补），照 `metabolism_budget.py` 的常数接入 | 中（新增一个有状态的后台循环 + 落盘） | 需要用户认可「她该随时间饿/渴/困」这套规则，否则等于凭空造行为 |
| B. 会话投递通道 | 插件拿到 push 后，用 `agent.followup(createUserMessage(...))` 追加到**已绑定会话**（dsh-schedule 用的就是这条） | 低（一个函数 + 门控） | 必须已绑定；未绑定则退回看板 |
| C. 两者都做 | A + B | 中 | 才真正闭环「她想发 → 你能收到」 |

### 7.5 未动代码说明

本轮只做诊断与取证，**未改任何运行时逻辑**。A 涉及新增行为规则（她会随真实时间饿/渴/困），属于产品口径，需用户确认后再实施；B 是实现层，可直接做。
