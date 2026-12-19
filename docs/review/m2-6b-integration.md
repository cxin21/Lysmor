# M2-6b 集成复审：H-1（M2 回滚开关未落地）修复复核
> **文档状态：review（审查/验收记录，非规范）** · 主题归口与最终状态见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)

- 复审对象：上轮报告 [docs/review/m2-6-integration.md](m2-6-integration.md) 唯一 high **H-1** 的修复（impl-m2-4c + impl-m2-5b），以及无回归抽查。
- 审查范围：只验证 H-1 配置/服务端/客户端三面、回滚路径、默认配置回归、既有测试未放松、src↔lib 同步与两组变异负控；上轮已通过的 S-03/04/05/21/22/23 与 M1 回归不重复全量探针。
- 独立探针工件：`.out/rev-m2-6b/probe.mjs`（自写，31 checks）、`probe-output.json`、`sha-table.txt`；变异记录 `mut-a-probe.json`、`mut-a-author-tests.txt`、`mut-b-probe.json`、`mut-b-author-tests.txt`。
- 硬约束：未改 `src/`、`tests/`、其它 `docs/`（仅新增本报告）；未提交 git。变异为临时修改 `src/index.js` / `src/client.js`，均已从原字节备份恢复并校验 sha256 与基线一致；`lib/` 全程未动。
- 最终结论：**pass（H-1 关闭）**；**M2 可关账进入 M3**（上轮已列的 medium/low 遗留按原清单带入，见 §7）。

## 0. 结论摘要

- 配置面、服务端面、客户端面三面均已落地：`playback.concurrency`（默认 2，1..4）与 `voice.streamSpeak`（默认 true）可配置、可归一、可往返；`/voice/queue` 下发两项；客户端 `SPEECH` 按 `st.limit` 调度并公开 `setConcurrency`，watcher 读取响应 `concurrency`。
- 回滚路径实测成立：`voice.streamSpeak=false` 时流式多段 text-delta（含工具轮旁白）整轮静音、无队列条目、无 speech/queued/cut；`turn-stopping` 仅把 final 经 `splitForSpeech(final:true)` 切句入队（顺序正确、无旁白、无重复），写回 outbox 仍含 final；工具→无收尾仍不念不写回；aborted 仍写回 `source=stop`。`playback.concurrency=1` 时客户端仅 1 路在途、按 seq 顺序逐句发起。
- 基线：指定 11 文件定向测试 **141/141 pass**；全量 `node --test tests/` **424 tests / 423 pass / 1 skip / 0 fail**；`speech-wiring` **34/34**、`playback-client` **19/19**；src↔lib **27/27 文件 sha256 一致（0 drift）**。
- 独立探针：**31/31 pass**（配置 5、队列 5、回滚 10、客户端 5、默认回归 6；总计 31，见 §3）。
- 变异负控 2/2 均真红并恢复：a) `speakStreamFrame` 忽略 `streamSpeak` → 作者回滚测试 3/3 红、独立探针回滚 8/10 红；b) `pumpFetch` 改回硬编码 `TTS_CONCURRENCY` → 作者 `playback-client` 3/19 红、独立探针客户端 3/5 红（含 `setConcurrency(1)` 串行 VM 用例 2≠1）。
- 现有测试断言未放松：与修复前快照逐文件对比，仅 `speech-wiring.test.mjs`（+190 行、0 删）与 `playback-client.test.mjs`（+105/-2）变更；后者 2 处删除仅为把硬编码断言 `st.inflight < TTS_CONCURRENCY` 改为可配断言 `st.inflight < st.limit` 及文件末尾空行，其余测试文件逐字节一致。
- 新问题：**无阻塞/无 high**；仅记非阻塞观察（§6）。上轮遗留的 M2-5-M-1..M-6、L-4、O-1 不在本次范围、状态未变。

## 1. H-1 关闭表（配置 / 服务端 / 客户端三面）

| 面 | 修复落点（行号） | 验证结果 | 状态 |
|---|---|---|---|
| 配置默认值 | `src/config.js:42` `playback: { concurrency: 2 }`；`:59` `voice.streamSpeak: true` | `DEFAULTS.playback.concurrency===2`、`DEFAULTS.voice.streamSpeak===true`；缺省配置 `loadConfig()` 返回 2/true，且调用 normalize 后 DEFAULTS 未被污染 | 通过 |
| 配置值域/类型归一 | `src/config.js:133` `'playback.concurrency': [1, 4, true]`；`:136` BOOL_PATHS 含 `voice.streamSpeak`；`:156-181` normalizeConfig | concurrency：`0→1`、`9→4`、`2.6→3`（实现为 `Math.round` 取整，记录）、`-3→1`、`'3'→3`、`'abc'→2`（非法回落默认），越界/取整写入 fixes；streamSpeak：`'false'→false`、`'true'→true`、`'0'→false`、`'1'→true`、bool 原样且 fixes 空 | 通过 |
| 配置持久化/合并 | `src/config.js:97-105` merge、`:205-213` loadConfig、`:242-285` saveConfig | 缺省文件 load=2/true；`saveConfig({playback:{concurrency:1},voice:{streamSpeak:false}})`→磁盘 raw JSON 1/false→load 1/false；再存 3/true→load 3/true；相邻默认字段（graceMs=200、tts.concurrency=2）保留；fixes 正确 | 通过 |
| 服务端队列下发 | `src/index.js:2925-2936` `/voice/queue` 响应加 `concurrency`（clamp 1..4，非法回落 2）与 `streamSpeak`；init=1 分支同样带 | 默认响应 `{ok:true, items:[], count:0, cursor:0, concurrency:2, streamSpeak:true}`；改配置 1/false 后普通与 `init=1` 均返回 1/false；原始脏配置 `concurrency:9, streamSpeak:"false"` 经归一后返回 4/false；`2.6` 返回 3/true | 通过 |
| 服务端队列既有语义 | 同上 | 有流式条目时 `count===items.length`、cursor 为数字且 ≥ 末条 seq；`init=1` 返回 items=[] 且保留 count/cursor；`since=cursor` 为空、`since=firstSeq-1` 含首条；tool-call-delta 后队列仅一条 `{cut:true}`、无 text、cursor 前进 | 通过 |
| 服务端回滚：整轮静音 | `src/index.js:830-834` `speakStreamFrame` 读 `loadConfig().voice.streamSpeak`，false 时仅 `cancelSpeechStream(sid)` 并 return（不建流、不排 grace、不入队） | 回滚 A：start 后 `streamSpeech` 不存在；旁白+3 句 final 共 4 段 text-delta 每段超 grace(30ms) 后队列无 text、`speech/queued`=0、`speech/cut`=0、无流式状态；frame end 后仍全无。回滚 B：含工具轮旁白同样静音、无 cut 条目；回滚 C/D 同样无流式入队 | 通过 |
| 服务端回滚：轮末只念 final | `src/index.js:1086-1137` turn-stopping 仍走 `classifyTurnSpeech` + `enqueueTurnFinalText`（`:1009-1066` 用 `splitForSpeech(final:true)` 切句） | 回滚 A：turn-stopping 后队列文本严格等于 `splitForSpeech(rawFinal,{final:true,minFirst:8,maxFirst:60,rest:32})` 3 片、顺序一致、sentenceId `s-7-1..3`、turn/lane/kind 正确、拼接无遗漏无重复、旁白零入队、`speech/queued`=3 且 payload 严格 `{id,lane,kind,seq,chars}`。回滚 B（工具轮）：仅 tool 后 final 切 2 片入队，无旁白、无重复 | 通过 |
| 服务端回滚：写回/不写回 | `src/index.js:1157-1271` writebackTurn 仍按 `classifyTurnSpeech.rememberedText` | 回滚 A/B：outbox 各 1 条，`assistant` 分别等于完整 rawFinal / 仅 tool 后 final，无旁白；回滚 C 工具→无收尾：队列无 text、无 speech/queued/cut、无 work/final、outbox 无记录（completed 不念不写回）；回滚 D：turn/end aborted 后 outbox 写回 1 条且 `source==='stop'`、assistant 非空，流式仍静音 | 通过 |
| 客户端并发上限 | `src/client.js:1746-1751` `limit: TTS_CONCURRENCY`（2）；`:1937-1945` pumpFetch 用 `st.inflight < st.limit`；`:1947-1953` `setConcurrency(n)` 对有限数字 `Math.max(1,Math.min(4,Math.floor(n)))` 后 `pumpFetch()` 并返回 limit；`:2180-2185` 公开 `setConcurrency` | VM 实测 clamp：0→1、9→4、-5→1、2.9→2、3→3；NaN/Infinity/字符串 `'2'` 不改上限。并发=1 入队 3 句仅 1 路在途，首路 settle 后才发下一路，请求体 seq 顺序 1→2→3、无多发；并发=3 三路立即并发；1→3 调高后 pumpFetch 立即补发到 3 路 | 通过 |
| 客户端 watcher 下发 | `src/client.js:3431-3439` poll 校验 alive/ok/stillOwner 后，`isNum(r.concurrency)` 时 `SPEECH.setConcurrency(r.concurrency)`（在 init=1 提前 return 之前） | 真实 VM 驱动 `HerSpeakWatcher`：首次 init=1 响应 concurrency=1 → setConcurrency(1) 被调用；第二 poll concurrency=3 → setConcurrency(3) 且 items 照常经 SPEECH.meta/enqueue 入队（sentenceId 正确）；第三 poll 字符串 `'2'` 被忽略；数字 9 原样转交（clamp 由 SPEECH 负责） | 通过 |
| 回滚组合可用性 | `playback.concurrency=1` + `voice.streamSpeak=false` | 配置/队列/服务端/客户端四段独立实测可同时生效：服务端轮末只念 final、客户端串行 TTS（1 路在途）；默认 2/true 下流式与并发行为保持 | 通过 |

**H-1 判定：closed。** 上轮指出的三点缺口（`playback.concurrency` 缺失、客户端硬编码不读配置、无关闭 M2 流式/退回整轮静音+串行的回滚路径）均已补齐并有独立行为证据。

## 2. 测试基线与 src↔lib

| 项目 | 实际结果 |
|---|---|
| 指定 11 文件定向命令（修复后、变异恢复后） | **141 tests / 141 pass / 0 fail / 0 skip**，exit 0，耗时约 6.5s |
| 全量 `node --test tests/` | **424 tests / 423 pass / 1 skip / 0 fail**，耗时约 36.5s（与任务预期一致） |
| `tests/speech-wiring.test.mjs` 单跑 | **34 tests / 34 pass / 0 fail** |
| `tests/playback-client.test.mjs` 单跑 | **19 tests / 19 pass / 0 fail** |
| src↔lib | 27 个 js 文件逐文件 sha256 全一致，**0 drift**（明细见 `.out/rev-m2-6b/sha-table.txt`） |
| 关键基线 sha256 | `src/config.js`=`lib/config.js`=`36c02191727b216ed9975ec78afb39c192fc160b40adc5fc659e5f769469a16c`；`src/index.js`=`lib/index.js`=`552a1598b5b02699f1b923a765b6478892d4ed5f21e62eb676da2ff0ad411949`；`src/client.js`=`lib/client.js`=`aa610a16077dfb4f7d519a49af07b171b96ab377b9e3df383b712ac49b6611f8` |

定向命令实际执行的 11 个文件：speech-wiring、playback-client、voice-stream、voice-runtime、say-wiring、config、voice-client、barge、progress、events、events-sse。

## 3. 独立探针结果（自写 `.out/rev-m2-6b/probe.mjs`）

运行方式：独立子进程 + 启动即设 `LYSMOR_COMPANION_DIR` 指向临时目录（`LYSMOR_TEST_HOOKS=1`），隔离 state/config/outbox；真实加载 `src/config.js`、`src/speech/splitter.js`、`src/index.js` 并真实 `apply` 假宿主（`makeFakeCtx`，路由/监听/定时器/outbox 均为真实实现），客户端用真实 `src/client.js` 切片在 `node:vm` 执行。**总计 31 checks，31 pass，0 fail，exit 0。**

| 分组 | checks | 结果 | 关键实测值 |
|---|---|---|---|
| 配置 | 5 | 5 pass | DEFAULTS 2/true；concurrency 0→1、9→4、2.6→3、-3→1、'3'→3、'abc'→2；streamSpeak 'false'→false、'true'→true、'0'→false、'1'→true、bool 原样；save/load 往返 1/false→3/true，sibling 默认保留 |
| `/voice/queue` | 5 | 5 pass | 默认 `concurrency:2, streamSpeak:true, items:[], count:0, cursor:0`；配置 1/false 后普通与 init=1 均 1/false；原始脏配置 9/'false'→4/false、2.6/'true'→3/true；既有 items/count/cursor/init/since/cut 语义均通过 |
| 回滚路径（streamSpeak=false, concurrency=1） | 10 | 10 pass | A 纯文本：4 段流式超 grace 无条目/无 speech 事件/无 streamSpeech；轮末 3 片 final 顺序正确、无旁白无重复、outbox assistant 完整 final；B 工具轮：旁白静音、无 cut、轮末仅 tool 后 final 2 片、outbox=final；C 工具→无收尾：无队列/无事件/无 work-final/无写回；D aborted：outbox 1 条 source=stop、assistant='做到一半被打断了。' |
| 客户端 VM | 5 | 5 pass | clamp 0→1/9→4/-5→1/2.9→2；串行 limit=1 请求体 seq 顺序 [1,2,3] 且每步仅 1 在途；并发 limit=3 [1,2,3] 三路同时在途；1→3 动态提升立即 3 路；watcher 真实 VM 调用序列 `setConcurrency(1)`→`(3)`，字符串 '2' 忽略，数字 9 转交，items 仍 enqueue |
| 默认配置回归（2/true） | 6 | 6 pass | S-03：frame end 前已有流式条目（首句前缀），turn-stopping 后队列恰为 `splitForSpeech(final)` 2 片无重复、`speech/queued`=2、outbox assistant=final 1 条；`/voice/played` 200 快照正确且不新增 speech/queued/cut；S-04：旁白流式入队 1 条→tool-call-delta 后队列仅 `{cut:true}`、`speech/cut` payload `{lane:'work',sentenceId:'s-11-1',offsetChars:0}`、工具期/end 不再入队→新 attempt final 流式 2 片、轮末不重念、总 queued=3、outbox=final 不含旁白；真实 `/voice/events` 路由 Last-Event-ID 回放帧信封含 session/lane/type/payload、speech/queued payload 键严格 `{id,lane,kind,seq,chars}`、speech 帧无正文无工具名泄漏 |

说明：探针中 SSE 的 work/state 帧出现既有 `category:"fs-read"`（M2-3 进度投影按工具名派生的类别，非工具名/参数/结果正文），属既有行为；已单独核对 speech/* 帧不含任何工具名或正文。

## 4. 变异负控记录（真做、恢复并校验 sha）

| 组 | 变异（工作树真实文件） | 原始 sha256 | 变异后 sha256 | 作者测试（变异下） | 独立探针（变异下） | 恢复后 sha256 | 结论 |
|---|---|---|---|---|---|---|---|
| **a** | `src/index.js` `speakStreamFrame`：`if (!streamSpeak) { cancelSpeechStream(sid); return }` → `if (!streamSpeak && false) { ... }`（忽略 streamSpeak，恒 true） | `552a1598b5b02699f1b923a765b6478892d4ed5f21e62eb676da2ff0ad411949` | `4cc89872cf709c40afd5b3fc203669e246e7d1be2d9096a3d48179e7a4be1a5d` | `node --test --test-name-pattern "streamSpeak=false" tests/speech-wiring.test.mjs`：**0 pass / 3 fail**，exit 1（回滚纯文本、工具轮、工具→无收尾三例均红） | `node .out/rev-m2-6b/probe.mjs rollback`：**2 pass / 8 fail**，exit 1（start 即建流、多段超 grace 后旁白与 final 入队、frame end 后仍有条目、轮末重复/旁白入队、工具轮旁白入队、无收尾也念、aborted 流式入队均被捕获） | `552a1598b5b02699f1b923a765b6478892d4ed5f21e62eb676da2ff0ad411949`（与 lib 及基线一致） | **真红，无缺口** |
| **b** | `src/client.js` `pumpFetch`：`st.inflight < st.limit` → `st.inflight < TTS_CONCURRENCY`（忽略 st.limit，回到硬编码 2） | `aa610a16077dfb4f7d519a49af07b171b96ab377b9e3df383b712ac49b6611f8` | `a73345f9de6430be95c0cfd465416ac1781992d26dc98d4cbfb1e676c233df2f` | `node --test tests/playback-client.test.mjs`：**16 pass / 3 fail**，exit 1（静态硬编码断言、setConcurrency 断言、动态并发 limit=1/limit=3 用例红） | `node .out/rev-m2-6b/probe.mjs client`：**2 pass / 3 fail**，exit 1（limit=1 串行：期望 1 路实际 2 路 `2 !== 1`；limit=3：期望 3 路实际 2 路；动态 1→3：提升后仍 2 路） | `aa610a16077dfb4f7d519a49af07b171b96ab377b9e3df383b712ac49b6611f8`（与 lib 及基线一致） | **真红，无缺口** |

- 两组变异均在 `src/` 真实文件上执行，测试/探针直接加载真实 `src`；执行后已用原字节备份恢复，恢复后 sha 与基线及 `lib` 逐字节一致，并复跑全量/定向/探针全绿。
- `lib/` 在变异期间未修改；恢复后 27/27 零漂移。

## 5. 现有测试断言是否放松

以修复前审查副本 `.out/rev-m2-6/mut-a/dsh-plugin/lysmor-companion/tests/` 为基线逐文件 sha256 对比：

- 仅 **`speech-wiring.test.mjs`** 与 **`playback-client.test.mjs`** 两个文件变化；其余 40 个测试/辅助文件逐字节一致。
- `speech-wiring.test.mjs`：`+190 / -0`（仅新增 M2-6 配置、回滚路径、队列下发用例，原有断言无删除/修改）。
- `playback-client.test.mjs`：`+105 / -2`：其中一处为原断言 `speech.includes('st.inflight < TTS_CONCURRENCY')` 改为 `speech.includes('st.inflight < st.limit')`（对应本次可配并发改动；同时新增 `st.inflight < TTS_CONCURRENCY === false` 反向断言，并新增 VM 串行/并发/提升与 watcher 下发用例），另一处为文件末尾空行删除。**未发现断言被放松**；新增断言对行为有判别力（变异 b 下 3 例真红）。

## 6. 新问题 / 非阻塞观察

本次复核未发现新的 blocker/high/medium 回归。以下仅为低优先级观察（不影响 H-1 关闭与 M2 关账）：

1. **动态下调并发不中止已在途预取**：`setConcurrency(1)` 在已有 2–3 路在途时只阻止新请求，已在途请求仍会完成，随后才稳定为 1 路；先设置后入队（回滚/正常启动路径）严格 1 路。符合「上限」语义，记录为非阻塞观察。
2. **配置读取失败时 `speakStreamFrame` 回落 `streamSpeak=true`**（`index.js:832-834` try/catch）：属于 fail-open 的保守默认；正常回滚通过显式配置 `false` 生效，已有测试覆盖。仅记录。
3. **`loadConfig()` 每帧读取一次配置**：文件 I/O 开销小但非零；当前无性能回归证据，记录供 M3 关注。
4. 上轮报告的遗留项 **M2-5-M-1..M-6、L-4、O-1/M2-6-M-1** 不在本次范围，状态未变，按上轮报告清单带入 M3；本次未扩大范围复验。

## 7. M2 是否可关账进入 M3

- **可以关账，结论 pass。** H-1 已关闭：配置/服务端/客户端三面均落地并有独立行为证据；回滚路径「`voice.streamSpeak=false` 整轮静音 + 轮末只念 final」与「`playback.concurrency=1` 串行 TTS」均实测可用；默认配置（2/true）下 S-03/S-04/`/voice/played`/SSE 信封回归通过。
- 基线健康：定向 141/141、全量 424/423 pass/1 skip/0 fail、新增测试 34+19 全绿、src↔lib 27/27 零漂移、两组变异均真红且恢复后 sha 与基线一致。
- 准出边界与上轮一致：真实 DSH 宿主端到端、真实浏览器/真机音频与弱网压力仍为 deferred；上轮 medium/low 遗留（O-1 写回 raw Markdown/think 需主控/产品裁定，M2-5-M-1 竞态、M-2 fetch 超时、M-3 turnBefore 回落、M-4 生命周期清理、M-5 lane 硬编码、M-6 重连补齐、L-4 等）按上轮 §9 清单带入 M3 优先处理，不阻塞本次 H-1 关闭与 M2 关账。