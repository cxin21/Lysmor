# M7 Stage 2（H-4 长回复朗读上限）独立审查报告
> **文档状态：review（审查/验收记录，非规范）** · 主题归口与最终状态见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)

- 日期：2026-12-18
- 审查者：独立子代理 m7-rev-cap
- 审查范围：`dsh-plugin/lysmor-companion` 工作树未提交实现，HEAD `96abe92e24060f58bb87bba77fdb6308bcb712c0`
- 设计基线：`docs/research/2026-12-18-m7-improvements-design.md` Stage 2（L42-L60）
- 变更文件：
  - `src/speech/speakcap.js`（新增）
  - `src/config.js`（+3：DEFAULTS 800 / NUM_RANGES 0..20000 整数）
  - `src/index.js`（enqueueSentences 预算/截断/诊断事件、currentSpeakMaxChars、speechCharsSpent、enqueueTurnFinalText 前缀快速路径）
  - `tests/speak-cap.test.mjs`（新增，14 用例）
  - `tests/config.test.mjs`（+1 用例，44 行）
  - `tests/index.js`（+1 import）

## 结论

**needs_revision**（1 个 medium 缺陷，其余为 low/信息项）。

核心链路（默认 800、0..20000 整数归一、0=不限、码点计、句末优先/硬截、不追加合成语音、T 线 talk 不受限、写回/rememberedText/outbox 完整、流式与轮末同轮共享预算、截断后封口、实时读配置、clearSpeechTurn 清理、事件无正文、既有 maxChars=400 不变）均通过设计对照、定向/全量测试、独立探针与负控验证。但存在一个**可复现的孤儿流（无 start 帧 / turn=null）预算绕过与状态残留**缺陷，违反「每个 W 线 turn 流式已入队句子计入该轮预算」与「轮末清理无残留」的要求，需修复并补回归测试后再放行。

## 1. 设计逐条对照

| 设计项 | 结果 | 证据 |
| --- | --- | --- |
| `voice.speakMaxChars` 默认 800，整数 0..20000，0=不限；`voice.tts.maxChars` 保持 400 | 通过 | `config.js` DEFAULTS L90、NUM_RANGES L169；`config.test.mjs` 新用例；定向测试通过 |
| `NUM_RANGES` 归一并写 fixes；v4 迁移兼容；负值夹 0、>20000 夹 20000、小数取整、数字字符串转换、非数字回落 800 | 通过 | 定向 config.test 通过（注：小数按 NUM_RANGES Math.round，800.6→801；`currentSpeakMaxChars` 再 floor，读盘已归一后一致） |
| 纯模块 `speech/speakcap.js`：码点计/不拆 surrogate、句末标点优先、右引号/括号并入、无标点硬截、不改入参、不 throw、maxChars<=0/非数不限 | 通过 | 仓库 5 组纯模块用例 + 独立探针：0.5 floor→空截断、2.9→2、20000 边界、20001 不抛、'0' 不限、emoji 不拆、remainingSpeechBudget Infinity |
| enqueueSentences 预算：按 `queuedBySession` 同轮已入队码点求和，remaining<=0 break，超剩余预算用 capSpeechText 截断入队并封口 | 通过 | 独立探针 a：2035 cp final → 781 cp 句末前缀；d：500 流式+final=800 cp；流式/轮末/多轮/多 session 全部符合 |
| 流式先念句子计入该轮预算；工具轮 commentary 已入队也计入 | 通过 | 独立探针 d2：80 cp commentary + 720 cp final = 800（speech/queued 事件 chars 累计 800）；d3：cut commentary 为 final 前缀时前缀快速路径只补后缀，合计 800，无重复 |
| 轮末 final 路径：sanitize 后预算、前缀快速路径避免分组差异/截断重念；spokeTurns 保持不重念 | 通过 | 探针 e2：流式 LONG 截到 781 后轮末 final 不再追加、总朗读 781 且是完整 final 纯前缀；d 前缀保留无重读；仓库 H-4 e1/e2 通过 |
| 截断后封口语义（句末截断 spokenChars<cap 后不再续拼）与设计一致 | 通过 | `truncated:true` 写入 queuedBySession；`speechCharsSpent` 遇 truncated 返回 cap；探针 a/e2/d2/d3 验证 |
| 不追加合成语音 | 通过 | 仅截断前缀；`speech/truncated` payload 仅 `{turn, originalChars, spokenChars, maxChars}` 数字/turn，无正文；纯模块无拼接 |
| T 线 `lane='talk'` 不受限（`/voice/say` talk 直接 queueSpeak） | 通过 | 探针 probe-talk：1056 cp 回答 queue lane=talk/kind=chat 全文、无 truncated、无 speech/queued、无 speech/truncated；8/8 通过；仓库 H-4 f 通过 |
| 写回/rememberedText/outbox 仍使用完整 final（含末尾标记） | 通过 | 探针 a/b/c/d/d2/d3/e2/e3/g/f：outbox assistant 均等于原始完整 final；负控 b 证明截断写回会让 5 个用例变红 |
| 实时读配置：每轮/每次入队读当前 config，改动下一轮生效 | 通过 | `loadConfig()` 每次读盘；独立探针 g：800→120（101 cp 句末）→0（2035 全文）→99999（归一 20000，全文）→-5（归一 0，全文）逐轮生效 |
| 事件诊断无正文；speech/queued 字段兼容 | 通过 | 探针 a：speech/queued keys 恒为 `chars,id,kind,lane,seq`；speech/truncated 仅数字/turn；24 条相关事件 JSON 无正文/末尾标记/句子 |
| clearSpeechTurn 轮末清理，无预算残留；多 session/多 turn 独立 | 通过（常规路径） | 探针 a/f：写回后 queuedBySession/spokenByTurn 清理；turn112/113 与 sid2 均获得全新 781/800 预算；但孤儿 null-turn 路径见 M1 |
| `chars` 字段维持 `text.length` 兼容语义 | 通过（有信息项） | 探针 a/emoji：chars===text.length；emoji 场景 sumChars=1558 而码点预算=800（L3） |
| 对 Stage 1 barge/播放客户端影响 | 通过 | 定向 barge-gate/playback-client 通过；item 仅多可选 `truncated:true`，payload 结构不变；全量 942 通过 |

## 2. 独立验证证据

### 2.1 仓库测试（亲自运行）
- 定向命令：
  `node --test tests/speak-cap.test.mjs tests/config.test.mjs tests/speech-wiring.test.mjs tests/interjection-order.test.mjs tests/playback-client.test.mjs tests/barge-gate.test.mjs tests/addressee-wiring.test.mjs tests/metrics.test.mjs`
  → **174 tests / 174 pass / 0 fail / 0 skip**（exit 0，约 6.9s；含新增 14 个 speak-cap 用例）。
- 全量：`node --test tests/` → **942 tests / 941 pass / 1 skip / 0 fail**（exit 0，51635ms），与实施者自述数字一致。
- 既有测试断言未削弱：`git diff` 显示 `tests/config.test.mjs` 仅尾部新增 1 用例，`tests/index.js` 仅新增 1 行 import；`tests/speak-cap.test.mjs` 为新文件；未删除/放宽既有断言。

### 2.2 独立探针（自写，位于 `dsh-plugin/lysmor-companion/.out/rev-m7-2/`）
- `probe-w.mjs`：临时目录隔离 `LYSMOR_COMPANION_DIR`，动态 import 真实 `src/index.js` 并 `apply(makeFakeCtx)`，走真实 HTTP 路由（/voice/session-mode、/voice/queue）、真实 `agent/assistant-stream` / `session/event` / `agent/turn-stopping` 事件、真实 outbox 文件。**核心 66/66 通过**，覆盖：
  - a 长 completed final（2035 cp，带末尾标记）默认 800：781 cp、句末标点结尾、纯前缀、末尾标记未朗读；outbox 1 条 assistant===完整 final；写回后 queuedBySession/spokenByTurn 清理；speech/truncated 仅 1 条且 payload 无正文；事件无正文泄漏。
  - b 短 final（17 cp）全文、无截断标记/事件、outbox 完整。
  - c `speakMaxChars=0`：2035 cp 全文入队，无 truncated/事件，outbox 完整。
  - d 流式 500 cp 前缀 + 轮末 final 至 2500 cp：总 800 cp、流式前缀保留、无重读、outbox 完整、清理。
  - d2 工具轮 commentary 80 cp 已入队后被 tool-call cut + 不同 final 60 句：final 仅再入 720 cp；speech/queued 事件总 chars=800；outbox 完整；清理。
  - d3 cut commentary 是 final 前缀：前缀快速路径只入 suffix 720 cp，commentary+suffix=800 且为完整 final 前缀、无重复；outbox 完整。
  - e2 长流式截到 781 后轮末同文 final：不再追加、总 781、outbox 完整。
  - e3 长 commentary 流已截断封口后 tool cut + 新 final：final 不再朗读，speech/queued 总 chars=781≤800，outbox 完整。
  - g 实时配置：800→120→0→99999→-5 各下一轮生效（归一行为与 config 一致）；f 多 turn turn112/113 各 781 cp 独立、清理；sid2 独立 781 cp、清理。
  - emoji 接线：60×19 cp emoji 句：总 800 cp、纯前缀、`isWellFormed()` 无拆代理对（硬截在剩余 2 cp 的 emoji 上，符合「无句末标点硬截断」）；chars 兼容 UTF-16。
  - 纯模块补充边界：0.5/2.9/20000/20001/'0'/emoji/remainingSpeechBudget 全部通过。
- `probe-talk.mjs`：临时目录 + 假 agents talk host + 真实 apply + /voice/say 路由；talkReply 1056 cp；响应 route=talk、talk.ok=true、talk.text 完整；queue 仅 1 条 lane=talk kind=chat 全文、无 truncated；无 work 项、无 speech/queued、无 speech/truncated。**8/8 通过**。

### 2.3 负控（真实变异 → 跑测试 → 恢复 → sha256 核对）
| 组 | 变异 | 结果 | 恢复 |
| --- | --- | --- | --- |
| a | `src/index.js` L2053 `const limited = cap > 0` → `const limited = false`（去掉入队预算截断） | `tests/speak-cap.test.mjs` **exit 1，14 tests / 8 pass / 6 fail**：H-4 a+b、e1、e2、turn=null 边界、g1、g2 全红 | 恢复后 sha256 `5b1d52b07e54e45e58129d56310252d769424ae74f2b9f3acdbc7c4255105cb9` 与变异前一致；重跑 speak-cap **14/14 pass** |
| b | `src/index.js` L2744 outbox rec `assistant: String(assistant \|\| '').slice(0, 32000)` → `capSpeechText(String(assistant \|\| ''), currentSpeakMaxChars()).text`（截断作用于写回/outbox） | **exit 1，14 tests / 9 pass / 5 fail**：H-4 a+b、e1、e2、g1、g2 写回完整断言全红 | 恢复后 sha256 一致 |
| c | `src/index.js` L2129 `if (n < 0) n = 0` → `if (n <= 0) n = 800`（maxChars=0 仍截断） | **exit 1，14 tests / 13 pass / 1 fail**：H-4 d 红 | 恢复后 sha256 一致 |
| d | `src/index.js` L4859 talk queueSpeak `text: rep.text` → `capSpeechText(rep.text, currentSpeakMaxChars()).text`（T 线也套预算） | **exit 1，14 tests / 13 pass / 1 fail**：H-4 f 红 | 恢复后 sha256 一致 |

负控备份/日志：`.out/rev-m7-2/neg-backup/index.js.orig`、`neg-a.log`、`neg-b2.log`、`neg-c.log`、`neg-d.log`、`neg-a-restored.log`、`directed-final.log`。全部恢复后 6 个变更文件哈希与审查开始前完全一致（`hashes-before.txt` 对 `hashes-after.txt` 无差异）：
- `src/speech/speakcap.js` `925c88de038eb2241f5685fcee6ace6e116d9a9dbdec1c4a5df3866f260e91b3`
- `tests/speak-cap.test.mjs` `fde9487e1300aebe7328e4cfb2d303f683b67f43302047d026d1e648743105b3`
- `src/config.js` `1b74d832218311f740b2078d72705351e5b2dfc606483175e2f151707d4259f8`
- `src/index.js` `5b1d52b07e54e45e58129d56310252d769424ae74f2b9f3acdbc7c4255105cb9`
- `tests/config.test.mjs` `fed34fa4be8683367b5135b92893595e317da3a815a86c26df92a9434c0682d6`
- `tests/index.js` `9421abbe5962da3594db5d141ac253662aa0f995f174b8f553cb7003f09f78f3`
- 恢复后定向 8 文件重跑：**174/174 pass, exit 0**。`git status` 仅剩原 4 个修改 + 2 个新增未跟踪（+原有无关 data/、runtime 备份），未污染仓库。

## 3. 测试质量评估

- `tests/speak-cap.test.mjs` 真实加载并 `apply(src/index.js)`（makeFakeCtx），经真实 /voice/session-mode、/voice/queue、/voice/say 路由、真实事件总线、真实 outbox 文件断言，不是纯模块/源码字符串假接线；97 行起 setupSpeech 的流式/轮末/写回路径与真实 handler 一致。
- H-4 f 的 `finally` 调用 `metrics.resetMetrics()`：确实会清空 metrics 单例全部样本而非仅清理本用例新增打点；本文件里 f 是最后一个用例、其它测试文件在 `node --test tests/` 下独立进程运行，实际未掩盖任何断言或其它测试；但属于较粗的清理，见 L2。
- 覆盖缺口：仓库测试未覆盖「实时配置变更下一轮生效」（本次探针 g 已验证实现正确，建议补一条回归）；未覆盖「孤儿 turn=null 流式 + 数字 turn final」组合（M1 即此路径）。`config-v4.test.mjs` 未新增 speakMaxChars 断言，但 `config.test.mjs` 已覆盖迁移/归一，不算缺口。

## 4. 问题清单

### M1（medium，必须修）孤儿流 turn=null 预算绕过 + 清理残留
- 位置：`src/index.js` L2050-2054（enqueueSentences 以 `speechTurnKey(cur.turn)` 取预算）、L2134-2146（speechCharsSpent 仅按同 `speechTurnKey` 过滤）、L2254-2257（无 start 帧时创建 `turn:null` 的 cur，注释与测试明确这是受支持的孤儿 attempt 路径）、L2470-2506（前缀路径按同 turn key 过滤 queuedBySession）、L2550-2564（clearSpeechTurn 只删传入 turn 键，`na` 条目不会随数字 turn 写回清理）。
- 复现（独立探针 `probe-w.mjs`，真实 apply + 事件）：
  1. 绑定的语音会话收到无 start 帧的 `agent/assistant-stream chunk`（attemptId='orp1'，LONG 2035 cp）→ queuedBySession 在 turn=null/'na' 键下入队 781 cp（受预算截断）。
  2. 随后正常轮末 `agent/turn-stopping {turn:301}` + assistant/message LONG → `speechCharsSpent(sid,301)` 看不到 null 条目，预算从 0 重新算；前缀路径也看不到 'na' 条目（queuedJoined 为空），fallback 去重只按 turn=301 过滤；final 再次入队 781 cp。
  3. 实测 `ORPHAN_NULL_STREAM_CP=781`、`ORPHAN_TOTAL_SPOKEN_CP=1562`（同一轮回复被朗读两遍 781 cp，远超 800 上限）；写回后 `ORPHAN_AFTER_CLEANUP queuedBySession.has=true nullEntries=21`，21 条 'na' 条目残留；后续同会话 orphan/ null-turn 预算永久处于封口状态（stale truncated 条目仍在），且无界累积（每次 orphan 最多 64 条队列项对应映射）。
- 影响：仅在流式 attempt 缺失 start 帧 / start 未带 turn（插件加载中途、宿主兼容路径等）时触发；正常带 turn start 的路径已由既有测试与探针覆盖，无此问题。但它直接违反设计「流式先入队的句子计入该轮预算」「每个 W 线 turn 总朗读 ≤800」「轮末清理后无残留」，且代码/测试显式支持 turn=null 路径，属真实缺陷而非理论边界。
- 必需修法（任选其一，建议前两者组合）：
  1. 在 `speechCharsSpent` / 前缀路径计算数值 turn 的预算时，把同 sid 的 `turn == null`（'na'）已入队条目计入本轮 spent（或在首次拿到数字 turn 时把这些 orphan 条目重新归属/合并进该 turn 键）；一旦该轮任一条目 truncated 同样封口。
  2. `clearSpeechTurn(sid, turn)` 在清理某会话数字 turn 时同步清理该 sid 的孤儿 'na' 条目（或由写回/中止清理统一清理），避免 queuedBySession 残留与后续 null-turn 永久封口；确保多轮交错时不会误删另一正在进行的孤儿流（可用 attemptId/时间关联）。
  3. 增加回归测试：无 start 帧 chunk（或 start 无 turn）先入队 ≤800，再以数字 turn 轮末同文 final，断言总入队码点 ≤800、不重读、写回完整、写回后 queuedBySession 无 null 条目残留。

### L1（low）`voice.speakMaxChars` 布尔脏值经 NUM_RANGES 被当作 0/1
- 位置：`src/config.js` L169、L317-334（`Number(false)=0`、`Number(true)=1`，int 归一后夹取）；`src/index.js` L2121-2132 对已归一值放行。
- 现象：配置写 `"speakMaxChars": false` 会被归一为 0（=不限制，反而关掉上限），`true`→1（只读 1 码点）。设计说非法值归一（NUM_RANGES），但 0 在本字段有「不限」语义，布尔脏值应回落默认 800 而非关上限。建议对 bool/null/空串等非数值类型在 normalizeConfig 中回落到 800（或把该字段从通用 Number() 路径单独处理并补用例）。非阻塞。

### L2（low）H-4 f finally 使用全量 `metrics.resetMetrics()`
- 位置：`tests/speak-cap.test.mjs` L527-533。
- 会清空 metrics 单例所有样本而非仅本用例新增打点。当前 f 是本文件最后用例且其它测试文件独立进程，未观察到掩盖回归；若后续在 f 之后加依赖 metrics 的用例或改测试并发，有掩盖风险。建议改为记录/恢复自身涉及的计数器或把 cleanup 限制到具体 stage。

### L3（low/信息）`chars` 字段保持 UTF-16 `text.length`，与码点预算口径不同
- 位置：`src/index.js` L2085（`chars: text.length`）、`src/speech/speakcap.js` L30-55（码点）。
- 实测 emoji 场景总预算 800 码点，但 speech/queued 事件与 item 的 chars 总和 1558；播放/写回内部使用 text.length 口径一致，无功能破坏；但任何下游监控若把 `chars` 当预算字符数会误读为超限。设计允许「按码点计更佳」，保留兼容语义可接受，建议注释/文档说明或诊断事件另给 `spokenCodePoints`。

### L4（low/信息）filler nudge 直接 queueSpeak 不经过预算
- 位置：`src/index.js` L5741——`kind:'filler'` 的 10 字提示直接 queueSpeak，不进入 queuedBySession/预算。默认 `progress.nudgeEnabled=false`，属进度提示非回复正文；若严格按「W 线 turn 实际送入 TTS 队列总量 ≤800」字面口径，长轮+nudge 可能 810 字符。建议明确 filler 不计入或将其文本计费；非阻塞。

## 5. 结论与放行条件

- Stage 2 主契约在正常路径（带 turn 的 start 帧）全部满足，测试与负控扎实，独立探针 a-i 全部有证据。
- 由于 **M1** 是可复现的预算绕过（同轮重复朗读 781+781=1562 码点）与 queuedBySession 残留，按阶段门禁判 **needs_revision**：请实施者修复 M1 并补回归用例（建议顺带处理 L1/L2），再交复审。L3/L4 可留作后续清理项。

## 6. 证据文件索引（均在 `dsh-plugin/lysmor-companion/.out/rev-m7-2/`）
- `probe-w.mjs`（独立 W 线探针，66/66 核心通过 + 1 adversarial 复现 M1）
- `probe-talk.mjs`（独立 T 线探针，8/8 通过）
- `full-test.log`（全量 942/941/1/0）
- `directed-final.log`（恢复后定向 174/174）
- `neg-a.log` / `neg-b2.log` / `neg-c.log` / `neg-d.log` / `neg-a-restored.log`
- `hashes-before.txt` / `hashes-after.txt` / `neg-backup/index.js.orig`
