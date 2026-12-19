# M4-3 协议握手 / outbox 四类错误 / 三处时间表示 审查报告
> **文档状态：review（审查/验收记录，非规范）** · 主题归口与最终状态见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)

- 审查对象：`dsh-plugin/lysmor-companion/src/brain/protocol.js`（新，203 行）、`src/bridge.js`（330 行）、`src/outbox.js`（385 行）、`src/index.js`（5111 行；held/proto 接线、writebackTurn、健康/面板/outbox 路由）、`runtime/fish_runtime/lifekernel/standalone_webchat.py`（`/api/health`、`/api/turn` 幂等）、`tests/protocol-held.test.mjs`（18 例）、`tests_py/test_protocol_handshake.py`（4 例）、`tests/index.js`。
- 设计依据：`docs/research/2026-12-17-system-refactor.md` §3.8（608-616）、§3.10（640-648）、§5.8（实际行 987-1003）、§6 F-01/F-03/F-14（1082/1084/1095）、§8 S-30/S-31（1234-1235）与负控（1264）。（任务书写的 985-1001 行号在当前文件里整体下移 2 行，内容一致。）
- 审查方式：只读代码审查 + 独立临时脚本探针（`.tmp-m43-review/`）+ 真变异并恢复 + 全量/定向测试复跑。
- 硬约束遵守：除本报告外未改 `src/`、`tests/`、`docs/` 任何文件；未提交 git；4 组变异均从原始备份恢复并逐一核对 SHA256。

## 结论：pass

必跑测试、独立探针、三组变异负控与 S-31 时间负控全部按预期：正控全绿、负控全红、源码恢复后哈希逐字节一致。S-30/S-31 核心验收成立，未发现 blocker/high。存在 4 项 medium 风险/口径偏差（离线冷启动发现失败被归为 timeout 而非 refused；408/429 归 4xx 直接 dead；held 持续 4xx 阻塞后续且不自动 dead；`LYSMOR_TEST_HOOKS=1` 跳过自动握手导致生产/测试路径分叉）与若干 low 项，均不阻塞本卡合入，建议按问题清单收口或由 lead 决定是否转后续卡。

---

## 1. 必跑测试结果

| 命令 | 结果 |
|---|---|
| `cd dsh-plugin/lysmor-companion && node --test tests/protocol-held.test.mjs` | **tests 18 / pass 18 / fail 0 / skipped 0**（约 558ms） |
| `cd dsh-plugin/lysmor-companion && node --test tests/` | **tests 615 / pass 614 / fail 0 / skipped 1**（约 49.98s） |
| `python3.12 -m unittest tests_py.test_protocol_handshake tests_py.test_turn_idempotency tests_py.test_memory_writer_fts tests_py.test_static_guard tests_py.test_recall_v2 tests_py.test_backup -v` | **Ran 35 tests in 9.693s / OK** |

- 全量 Node 唯一 skip 为 `tests/replay/replay.test.mjs` 的「未设置 LYSMOR_SESSION_DIR（CI 上没有真实会话日志）」，属环境性 skip，与 M4-3 无关；全量结果中没有 `not ok`。
- Python 解释器：`C:\Users\Administrator\.local\bin\python3.12.exe`。`tests_py` 均用临时 `LYSMOR_DATA_DIR`/临时 DB，不碰真实数据。
- 真实 `data/state/dsh_turns.jsonl` 已先备份到 `.tmp-m43-review/dsh_turns.jsonl.bak`：审查前 SHA256 `2BFABC4EE049998812DD569D569C4522813BB47A4733B1ED072A4AC44936AB6D`，size=15752；测试/探针后复查 SHA256 与 size 完全一致（HASH_MATCH）。
- 测试输出中的「恢复演练失败/重复正文 hash」等红字均为 `test_memory_writer_fts`/`test_backup` 内部的故意负控夹具输出，unittest 最终 OK。

---

## 2. 设计对照表（§5.8 第 1-5 条 + 相关条款）

| 设计条款 | 实现与证据 | 判定 |
|---|---|---|
| §5.8-1 握手：启动与每次重连读 `/api/health` 的 `{protocolVersion, schemaVersion}`；不匹配 → 对话继续，写路径进独立 `data/held/turns.jsonl`（不动 outbox 游标、不占队头、不过期），面板显示 held 计数与原因 | `protocol.js` `LOCAL_PROTOCOL_VERSION=4`/`LOCAL_SCHEMA_VERSION=4`、`parseHealth`/`compatible`/`createProtocolState`（version→`shouldHold()=true`，unreachable/timeout/http/health 不 hold）；`bridge.handshake` 读取 health 并返回 `{compatible:false, reason:'version'}`；`index.js:338-364` `runHandshake` 在启动 `setTimeout(0)`、poll 每 2 tick（默认 6s×2≈12s）、`lysmor_health`、`/api/lysmor/health`、outbox 首次发送前（`checkedAt==null`）触发；`writebackTurn`（`index.js:2422-2428`）`proto.shouldHold()` 时 `held.append(prepareTurnRecord(rec))`，不 append outbox；outbox `send`（`index.js:376-381`）抛 `E_VERSION_MISMATCH`，`outbox.js:343-346` 转 held 并推进游标释放队头；held 独立文件 `STATE_DIR/held/turns.jsonl`、无过期清理。独立探针 A1-A23 验证：999 时对话/tools 正常、held 按序增长 2 条、outbox shard 不存在、无 POST /api/turn；恢复 4 后 `runHandshake` 按序补投 2 条并移除 held，outbox 仍无 shard。 | 通过（另见 L2/L3/L4 备注） |
| §5.8-1 面板可见 held 计数与原因 | `protocolSnapshot()`（`index.js:324-336`）返回 `compatible/reason/local/remote/checkedAt/error/held{count,bytes,oldestAt,newestAt,warn,reasons}`；`/__lysmor-companion/panel`、`/__lysmor-companion/outbox`、`lysmor_capabilities`、`/api/lysmor/health`、`lysmor_health` 文本均暴露；探针 A10-A16、C2-C4 验证 held.count/warn/reasons 可见（含 >100 条与 >7 天 seeded 场景）。注意：`src/client.js` 无 protocol/held 渲染，仅 JSON API 暴露（见 L3）。 | 通过（API 面） |
| §3.8 `/api/health` 保留旧字段并加 `{protocolVersion, schemaVersion, ts}` | `standalone_webchat.py:2346-2350` 保留 `ok/mode/port/ts` 并 `payload.update(protocol_info())`；独立 Python 探针：200、`ok=true`、`mode=standalone`、有 port/ts、`protocolVersion=4`、`schemaVersion=4`；插件 `bridge.healthCheck` 仍返回 `bridge/mode/proactive/triState` 并附 protocolVersion/schemaVersion（探针 A16）。 | 通过 |
| §5.8-2 幂等：`POST /api/turn` 加 `idempotencyKey`（沿用 turnId），鱼脑按 key 去重；响应加 `accepted` | 插件 `bridge.postTurn` 发送 `idempotencyKey`（`rec.idempotencyKey || rec.turn_id`）、`turn_id`、Header `Idempotency-Key`；`outbox.turnId` 为 `trn_<sha1(sid|turn|normalizeText(assistant))[:16]>`。Python `_turn_idempotency_key` Header 优先、其次 body `turn_id/idempotencyKey`；`_TURN_WRITE_LOCK` 串行化「查 key→写 NDJSON→记 key」，`turn_ids.json` 持久化（最多 5000，写失败降级内存并返回 `idempotency_degraded/warning`）。独立探针：同 key 两次（body/Header 各一）→ 第一次 `200 accepted=true`、第二次 `200 duplicate=true accepted=false`，只落 1 行；另一 key 重复同样；空内容 `400 ok=false accepted=false`；无 key 老客户端两次均 200 accepted=true 各落一条（向后兼容）。`tests_py/test_turn_idempotency.py` 并发 2 线程同 key 只落 1 条通过。 | 通过 |
| §5.8-3 / §3.10 四类错误：timeout/refused/http-4xx/http-5xx/version 分开重试；4xx 直接 dead；refused 退避 0.5/1/2/4s 上限 30s；5xx/timeout 退避 | `outbox.classifyError` 五类归一（status≥500→http-5xx，≥400→http-4xx；TimeoutError/ETIMEDOUT→timeout；ECONNREFUSED/fetch failed TypeError→refused；version 码/消息→version）；`backoffDelay`：refused 500/1000/2000/4000/8000/16000/30000 封顶 30s，timeout/5xx 默认 1000/4000/15000/60000 递增至平台，4xx/version=0；`drain`：2xx 推进游标；4xx `appendDead(rec,'http <status>','http-4xx',status)` 后推进游标；timeout/refused/5xx 不推进游标、`schedule(delay)` 重试；version `routeToHeld` 后推进游标、重置 attempt。独立探针 15/15：4xx→dead 2 条 errorClass=http-4xx/status=422/byClass 2/cursor 前进；5xx 三次失败退避 20/50/120ms 递增后成功且不产生死信；timeout 退避 15/40ms 递增后成功；refused 退避 10/25/60ms 递增后成功；version 首条进 held、第二条继续发送成功、pending=0/poison=0/held=1/cursor 前进；`scan().byClass/held` 正确。 | 通过（另见 M1/M2/L1） |
| §5.8-4 三处时间：outbox `created_at` ISO UTC → `documents.created_at` 本地 `YYYY-MM-DD HH:MM:SS` → `metadata.create_time` epoch 秒；禁止 ISO 原样写入 | `bridge.postTurn`（`bridge.js:227-240`）用 `toLocalSql(rec.created_at)` 转本地 SQL 再发；held 保留 ISO UTC，补投同样走 `postTurn`；`memory_consolidate.consume_dsh_turns` 解析 ISO/本地并把 `created_at` 交 `memory_writer.write`，writer `_resolve_times` 统一产出本地 `created_at` + `metadata.create_time` epoch 秒；`verify_timestamps` 严格拒绝 ISO 原样 `created_at` 且校验 `create_time` 误差 ≤1s。独立全链路探针（真 outbox.append → 真 bridge.postTurn → 临时 Python `/api/turn` → `consume_dsh_turns` → 临时 SQLite）：outbox `2026-12-17T14:10:02.439Z` → 鱼脑 NDJSON `2026-12-17 22:10:02` → DB `created_at=2026-12-17 22:10:02`、`metadata.create_time=1797516602.0`，三者最大差 **0.439s < 1s**，`verify_timestamps ok=true`；DB 级负控把 `created_at` 改回 ISO 后 `verify_timestamps ok=false`，issue=`created_at_not_local:'2026-12-17T14:10:02.439Z'`。Node 侧负控：把 `postTurn` 改回 ISO 原样发送后 `protocol-held.test.mjs` 2 例变红（见 §4）。 | 通过 |
| §5.8-5 分片与上限：outbox 5MB×5 保留；held 单独计数告警（>100 条或 >7 天） | `OUTBOX_DEFAULTS={shardBytes:5*1024*1024, keepShards:5, maxRecords:2000, windowMs:1h, backoffMs:[1000,4000,15000,60000]}`；`reclaim` 保留最后 keepShards 个分片 + 当前游标分片。`HELD_DEFAULTS={maxCount:100, maxAgeMs:7天, maxBytes:5MB}`；`held.scan()`：`recs.length > 100`→`count`，最旧 `now-oldest > 7天`→`age`，`bytes > maxBytes`→`bytes`，`warn=reasons.length>0`；held 只告警不自动清理/过期。独立探针：100 条不告警、101 条 warn/reasons=[count]；7天+1s 告警 age、6.9 天不告警；maxBytes=10 告警 bytes；探针 C 预置 101 条（含 1 条 8 天前）→ scan/panel/outbox/capabilities 全部 `warn=true,count=101,reasons=['count','age']`。 | 通过 |
| §6 F-01 鱼脑离线 → 写回进 held；面板「鱼脑离线」；退避重连恢复后补投 | 实现走 outbox：`runHandshake` 在 offline 时 `proto.update({compatible:false, reason:'unreachable'})`，`shouldHold()` 只对 `reason==='version'` 为真；`writebackTurn` 落到 `outbox.append`；独立探针 B1-B5：health refused 时 `shouldHold=false`、held 0 条、outbox 1 条 pending、outbox 未死信、面板 `protocol.reason` 为 unreachable/timeout 且 `held.count=0`。与 F-01/§5.8 失败回退段「离线写回进 held」字面不一致（详见 L2 评估）。 | 口径偏离（可接受，见 L2） |
| §6 F-03 protocolVersion 不匹配 | 同 §5.8-1；握手不匹配 → 对话继续、写路径 held、面板告警、升级完成后续投。探针 A1-A23 全过。 | 通过 |
| §6 F-14 outbox 满/积压 | `scan()` 暴露 pending/poison/byClass/held/oldestAt/newestAt/cursor/lastAckAt；面板/outbox 路由/capabilities 可见；dead 超 `windowMs`（默认 1h）带 errorClass 进 dead。 | 通过 |
| §8 S-30 伪造 protocolVersion=999 | 真 apply `src/index.js` + 假鱼脑 health 999：对话/16 个工具可用、不抛；写回进 `STATE_DIR/held/turns.jsonl`（2 条按序）、outbox 不增（shard 不存在）、无 POST /api/turn；健康/面板/outbox/capabilities/lysmor_health 均暴露 protocol.held 与 warn/reason；恢复 4 后 `runHandshake` 补投到假鱼脑按序成功并移除。 | 通过 |
| §8 S-31 升级后补投三处时间 <1s；负控 ISO 直写变红 | 独立全链路探针 spread=0.439s；DB 级 ISO 负控守卫红；Node `postTurn` ISO 变异 2 例红；Python `test_s31_plugin_local_created_at_roundtrip_and_iso_negative_control` 通过。 | 通过 |
| 不破坏既有路由/测试；`/api/health` 保留旧字段 | 全量 Node 615 例仅 1 例环境性 skip；Python 35 例全过（含既有 memory_writer/FTS/recall/backup/static_guard）；独立探针 A16 验证 `/api/lysmor/health` 仍返回 `bridge:'up'`、`mode:'standalone'`、`triState:'yellow'` 等旧字段；Python health 仍含 ok/mode/port/ts。 | 通过 |
| lib 未重建（不算缺陷，核对漂移范围） | `src/` 与 `lib/` 对比：`DIFF bridge.js`、`DIFF index.js`、`DIFF outbox.js`、`MISSING_IN_LIB brain/protocol.js`；lib 无 src 之外的额外文件，其余 src 文件与 lib 哈希一致。lib 目前不含 M4-3 逻辑（无 protocol.js、无 handshake/held/classifyError/toLocalSql），由 lead 统一 `node build.mjs` 重建。 | 提示（不算缺陷） |

---

## 3. 独立探针结果

探针脚本位于 `.tmp-m43-review/`（未改仓库 src/tests/docs）：`probe-protocol-outbox.mjs`、`probe_times.py` + `probe-times-send.mjs`、`probe-harness.mjs`、`probe_idempotency.py`、`mutate.mjs`。

### 3.1 protocol 纯逻辑 / held store（15/15 PASS）
- `parseHealth`：`{ok:true}` 缺字段→`{ok:true, protocolVersion:null, schemaVersion:null}`；`4.5`/`'4'`/`NaN`/`Infinity` 均→null；数组/undefined/坏 JSON→`{ok:false,null,null}`。
- `compatible`：双版本相等才 true；protocol 999 / schema 5 / 缺 schema / null / 字符串版本均 false；缺省 local 用常量 4/4。
- `createProtocolState`：初始 compatible=null/shouldHold=false；`version`→shouldHold=true，`unreachable/timeout/http/health`→false；可注入 now 写入 checkedAt；恢复 compatible=true→isCompatible true。
- held store：append 写 `<dir>/turns.jsonl`、保留传入 ISO、缺省用注入 now 的 ISO；100 条不告警、101 条 warn+count；7天+1s 告警 age、6.9 天不告警；maxBytes=10 告警 bytes；drain 按序发送，成功才移除，失败停在失败条并保留当前及后续（a,b 成功后 c 失败→文件剩 c,d；再补投 c 成功 d 失败→文件剩 d）；抛异常不吞且全部保留；`replay({send})` 与 `replay(fn)` 均可用；clear 后 count=0、bytes=0。

### 3.2 outbox 五类错误 / 退避 / 路由（15/15 PASS）
- `classifyError` 五类（TimeoutError/ETIMEDOUT/E_TIMEOUT_UPSTREAM→timeout；ECONNREFUSED/TypeError fetch failed→refused；400/404→http-4xx；503/502→http-5xx；E_VERSION_MISMATCH/class=version→version）。
- `backoffDelay` refused 0.5/1/2/4/8/16/30/30/30s；timeout 1/4/15/60/60s；http-5xx 同 timeout；4xx/version=0。
- 真 `createOutbox` + 假 send：4xx(422) → dead.jsonl 2 条、`errorClass='http-4xx'`、status=422、pending=0、poison=2、byClass['http-4xx']=2、游标前进；5xx 三次失败（20/50/120ms 退避日志递增且实测间隔 ≥15/40/100ms）后成功，期间 pending=1/游标不动，最终 pending=0/poison=0；timeout 两次失败（15/40ms）后成功；refused 三次失败（10/25/60ms）后成功，期间 pending=1/游标不动；version 首条进 held、第二条照常发送成功，pending=0/poison=0/held=1/cursor 前进，held 仅 1 条 turn_id 为第一条；send 返回 `{held:true}` 同样转 held 不堵队头。
- `scan().byClass/held` 正确；观察项：408/429 当前归 `http-4xx`（见 M2）。

### 3.3 三处时间全链路（outbox → bridge.postTurn → 鱼脑 → memory_writer → SQLite）
```
outbox_created_at      = 2026-12-17T14:10:02.439Z
fish_ndjson_created_at = 2026-12-17 22:10:02
db_created_at          = 2026-12-17 22:10:02
metadata_create_time   = 1797516602.0
outbox_epoch           = 1797516602.439
local_epoch            = 1797516602.0
spread_sec             = 0.439   (<1s)
consume                = {ok:true, written:1, skipped:0, scanned:1, warnings:0}
verify_timestamps      = {ok:true, checked:1, issues:[]}
sendLog                = [{ok:true, status:200}], outbox pending=0, poison=0
DB 级 ISO 负控         = {ok:false, issues:[created_at_not_local:'2026-12-17T14:10:02.439Z']}
```

### 3.4 真 apply index.js + 假鱼脑 harness（32/32 PASS）
- **A 组（protocolVersion=999，A1-A23 全 PASS）**：测试缝存在；`apply` 后 30ms 内 `proto.checkedAt===null`（证明 `LYSMOR_TEST_HOOKS=1` 跳过启动自动握手）；显式 `runHandshake()`→compatible=false/reason=version/remote=999；工具仍 16 个；两轮 `agent/turn-stopping` 对话路径不抛；`held/turns.jsonl` 增 2 条按序、均为 ISO created_at + `trn_` turn_id；outbox shard 不存在；`/api/turn` 调用数 0。`/__lysmor-companion/panel`：`protocol.compatible=false, reason=version, remote.protocolVersion=999, local=4`，`protocol.held.count=2,warn=false,reasons=[]`，`outbox.held=2,pending=0,poison=0`；`/__lysmor-companion/outbox`：`protocol.held.count=2, held=2, byClass` 各分类均 0；`lysmor_capabilities`：`protocol.held.count=2, reason=version, outbox.held=2`；`lysmor_health` 文本含 `protocol=false/version` 与 `held=2`；`/api/lysmor/health` 经 `connection.fetch` 路由返回 `bridge=up, mode=standalone, protocolVersion=999, schemaVersion=4, triState=yellow, protocol.held.count=2, protocol.compatible=false`。恢复 4 → `runHandshake()` compatible=true，假鱼脑收到 2 条按序、idempotencyKey 与 Header 均等于各自 turn_id、`created_at` 为本地 SQL 且三处时间 <1s；held 文件清空/held.scan count=0；outbox/panel 变 compatible=true、held=0；outbox shard 仍不存在。
- **B 组（health refused 离线，B1-B5 全 PASS）**：假鱼脑端口 1 关闭、`FISH_BRIDGE_NO_DEFAULT_CANDIDATES=1`。`runHandshake()`→compatible=false, reason∈{unreachable,timeout}, `shouldHold()===false`；写回一轮后 held 0 条、outbox 1 条 pending；outbox 路由 `pending=1, held=0, poison=0, protocol.held.count=0`；面板 `protocol.compatible=false, reason∈{unreachable,timeout}, protocol.held.count=0`。**离线不触发 held，走 outbox 重试**。
- **C 组（seeded held 告警可见，C1-C4 全 PASS）**：预置 `held/turns.jsonl` 101 条（含 1 条 8 天前）。`heldSnapshot()`：count=101, warn=true, reasons=[count,age]；panel/outbox/capabilities 均暴露 `held.warn=true,count=101,reasons`（capabilities/outbox 另有 `held=101`）。

### 3.5 Python `/api/turn` 幂等与 health 独立探针
- `/api/health`：200，`ok=true, mode=standalone, port/ts` 保留，`protocolVersion=4, schemaVersion=4`。
- 首次 `idempotencyKey=indep-key-1`（body）→ `200 {ok:true, saved:true, accepted:true, protocolVersion:4, schemaVersion:4}`；第二次仅 Header `Idempotency-Key: indep-key-1` → `200 {ok:true, saved:true, duplicate:true, accepted:false, ...}`。
- `turn_id=indep-turn-2` 两次 → 首次 accepted=true，第二次 duplicate=true/accepted=false。
- 空 user+assistant → `400 {ok:false, error:'empty turn', accepted:false, ...}`。
- 无键老客户端两次均 `200 accepted:true` 各写一行（兼容）；最终 NDJSON 4 行，turn_ids=`['indep-key-1','indep-turn-2',null,null]`，同 key 只落一条。

### 3.6 离线（health refused）与 F-01 字面偏离的评估
- **事实**：§5.8-1 把 held 定义为握手版本不匹配时的独立队列；§5.8-3/§3.10 把 refused 定义为「退避重试 + 提示鱼脑没开」；但 F-01（1082）与 §5.8 失败回退段（1001）写「鱼脑离线…写回进 held；恢复后按序补投」。实现选择：离线 `reason='unreachable'` 不 hold，写回进 outbox 重试；超过 `windowMs`（默认 1h）转 dead。
- **结论**：**在实现层可接受，不判缺陷/不阻塞**。理由：(1) §3.10 明确 refused→退避，§5.8-3 的 refused 0.5/1/2/4s 退避只有 outbox 重试路径才用得上；(2) 若离线也塞 held，held 会混入传输故障，补投时若鱼脑仍是旧版本会卡在队头，且与「held 不过期、只告警」语义冲突；(3) outbox 已有持久化、游标、幂等键、退避与 dead 兜底，离线写回不会丢（窗口内自动补投，超窗进 dead 可人工重投）。
- **偏离与建议**：字面 F-01/§5.8 回退段与实现不一致，需二选一收口：**建议 A（推荐）** 修订设计文档 F-01 与 §5.8 失败回退措辞为「离线 → outbox 退避重试（0.5/1/2/4s），超窗进 dead；面板显示协议不可达/outbox 积压；恢复后窗口内自动补投」，与 §3.10 对齐；**建议 B** 若产品坚持离线必须进 held，需另立卡：把 unreachable/timeout 纳入 hold、held 补投遇传输失败回退 outbox 重试而非队头阻塞，并同步改面板文案与测试。另注意窗口 1h 后 dead 不会在恢复时自动补投，若要求长时间离线也自动补投，需要调大 `windowMs` 或增加 dead 自动重投。

---

## 4. 变异负控记录（真改、真跑、真恢复，SHA256 记录）

原始哈希（审查前）：
- `src/bridge.js`：`949D82F51FBD289E49AD0C70662DDF59B833A0BB0888620DC810106F796D55DC`
- `src/outbox.js`：`6BC572C452B84721494DF843F16D74736D05BD944385AF57B0AFE5724020971C`
- `src/brain/protocol.js`：`C6BB7F6F40CA4065B9C1B353618A2979A47730AB35F3B8849AE4BAE5F95A3A8E`
- `src/index.js`：`68332117439FC69F283175EFB2456528DA9FFE5F91DA5C1042583CAE861FA75E`（未变异，恢复后复核一致）

| 组 | 变异（真改 src） | 变异后 SHA256 | 结果（`node --test tests/protocol-held.test.mjs`） | 恢复后 SHA256 |
|---|---|---|---|---|
| S-31 时间负控 | `src/bridge.js` `postTurn`：`const createdAt = rec.created_at ? toLocalSql(rec.created_at) : undefined` → `const createdAt = rec.created_at || undefined`（ISO 原样发送） | `1AE7B651A0440759D090E5789C9EEBCBD34CCB2D6729503378CE1D81EB889C9B` | exit=1，**pass 16 / fail 2**；红：`not ok 15 - postTurn 三处时间表示同一时刻（<1s）且 idempotencyKey 透传（Header + body）`、`not ok 18 - 真 apply：伪造 protocolVersion=999 → 对话/工具仍可用、writeback 进 held 不写 outbox；恢复 4 后按序补投且时间一致` | `949D82...D55DC`（与原始一致） |
| a) 禁用 version→held 分支 | `src/brain/protocol.js` `shouldHold()` → `return false`（写回不再进 held，走 outbox/直写） | `A6119B5A9108A558EF1B93DEDE5838298D380F408E71CD8F4F4E140C8EA52BB6` | exit=1，**pass 16 / fail 2**；红：`not ok 3 - createProtocolState：可注入 now；version 不匹配 shouldHold=true，unreachable 不占用 held 判定`、`not ok 18 - 真 apply：伪造 protocolVersion=999 → …` | `C6BB7F...5A3A8E`（与原始一致） |
| b) held 补投失败也移除 | `src/brain/protocol.js` `drain`：`if (!ok) return { sent, remaining: recs.length, failed: true, error }` → `if (!ok) { /* MUTATION: remove even on failure */ }`（继续 slice/rewrite/sent++） | `B2A57AF86ECED94EE605C2B1C00A9371D474312928F83B60B152AAB566587926` | exit=1，**pass 16 / fail 2**；红：`not ok 6 - held drain：按序补投，成功一条才移除一条；失败保留失败条目及后续`、`not ok 7 - held drain 异常：抛错不吞且条目保留；clear 清空` | `C6BB7F...5A3A8E`（与原始一致） |
| c) outbox 把 4xx 当可重试 | `src/outbox.js` `drain`：`if (cls === 'http-4xx') {` → `if (false && cls === 'http-4xx') {`（4xx 落入 timeout/5xx 重试分支） | `9F6F5AC6BA9479B6FB43CEB230060469EEB65FE591D6323B4F019BF7C39745E8` | exit=1，**pass 17 / fail 1**；红：`not ok 10 - outbox 4xx：直接 dead（errorClass=http-4xx，byClass 计数，游标前进不堵队头）` | `6BC572...0971C`（与原始一致） |

恢复后复核：`node --test tests/protocol-held.test.mjs` → 18/18 pass；四文件 SHA256 与审查前逐一一致（见上）；`data/state/dsh_turns.jsonl` 哈希不变。

---

## 5. 问题清单

### blocker
无。

### high
无。

### medium

**M1. 冷启动离线（鱼脑未启动/发现失败）在 outbox 里被归为 `timeout` 而非 `refused`，refused 0.5/1/2/4s 退避在主离线路径未生效**
- 位置：`src/index.js:382-384`（outbox `send` 调 `withBase()`，未捕获发现异常）；`src/bridge.js:78`（`throw new Error('endpoint discovery failed: no candidate responded with mode=standalone')`）；`src/outbox.js:60-64,338-341`（`classifyError` 对该消息返回 null，`drain` 回落 `'timeout'`）。
- 证据：独立执行 `classifyError(new Error('endpoint discovery failed: no candidate responded with mode=standalone'))` → `null`；`drain` 中 `cls = classifyError(err) || 'timeout'` → 记 `[timeout]`，退避走 1/4/15/60s；只有已缓存 `base` 后 `postTurn` 抛 `fetch failed/ECONNREFUSED` 才归 `refused`（0.5/1/2/4…30s）。独立探针 B 的离线写回即走该发现失败路径（outbox pending=1 确实在重试，但分类为 timeout）。
- 影响：违反 §5.8-3「refused 退避 0.5/1/2/4s（上限 30s）」在实际离线场景的落地，面板/日志也无法区分「鱼脑没开」与「慢响应」，dead 的 errorClass 最终为 timeout。
- 建议：让 `discoverEndpoint` 失败抛出带 `code:'E_REFUSED'`/`errorClass:'refused'` 的错误（或 `index.js` outbox send 捕获发现失败并转 `E_REFUSED`）；同时 `classifyError` 对 `/endpoint discovery failed|no candidate responded/i` 归 `refused`；补一条「真 apply + 离线发现失败 → outbox 重试日志/分类 refused」集成断言。

**M2. 408/429 归 `http-4xx` 直接 dead，与 outbox.js 自身注释「except 408/429」矛盾，且会永久丢失限流/超时轮次**
- 位置：`src/outbox.js:3-4` 注释「permanent 4xx (except 408/429) goes to dead.jsonl」；实现 `src/outbox.js:33-34` 对所有 `s>=400` 返回 `http-4xx`；`drain` 348-350 直接 dead。
- 证据：独立探针 `classifyError(null,408)==='http-4xx'`、`classifyError(null,429)==='http-4xx'`；设计 §5.8-3 字面「4xx 直接 dead」，但 §3.10/F-26 把限流/临时错误视为可恢复，且代码注释承诺例外。
- 影响：鱼脑限流（429）或代理超时（408）时，该轮写回永久进 dead（带 errorClass=http-4xx），不会重试，恢复后也不补投；对「记忆不丢」是行为回归风险。
- 建议：在 `classifyError`/`drain` 中把 408/429 排除出 dead（映射到 timeout/refused 的可重试退避，或单独 `http-429` 类），并补测试；若产品坚持按 §5.8 字面全 4xx dead，则至少修正 outbox.js 头部注释并在设计/验收里显式记录该行为变化。

**M3. held 补投遇持续 4xx 不自动 dead，且一条坏记录会永久阻塞其后所有 held 记录**
- 位置：`src/brain/protocol.js:167-189`（`drain` 只要 `sendOk` 为 false 就 `return {failed:true}`，保留该条及后续）；`src/index.js:349-357`（补投失败只记日志，`protocolSnapshot` 不暴露 last replay error）。
- 证据：held 的 send 是 `postTurn`，返回 `{ok:false,status:400}`；`sendOk` 判 false → 停止。独立探针中 held 失败保留行为正确（设计如此），但没有任何代码把持续 4xx 的记录移出 held 或跳过；`held.scan()` 仅按条数/年龄/字节告警。
- 影响：一条 payload 非法/字段超长导致鱼脑 400 的记录会让 held 永远停在第一条，后续记录无法补投，且 100 条/7 天告警只能提示「有积压」不能自愈；与 outbox「4xx 进 dead 不堵队头」策略不一致。
- 建议：held 补投时区分永久/暂时错误（`classifyError` 已有 http-4xx），对 4xx 转 `dead.jsonl`（errorClass=http-4xx）并继续补投后续；或在 `drain` 返回/协议快照里暴露失败原因与最后尝试时间；保持暂时错误/版本不匹配保留在 held。

**M4. `LYSMOR_TEST_HOOKS=1` 跳过全部自动握手，生产/测试行为分叉（已实测）**
- 位置：`src/index.js:338-341`（`runHandshake({auto:true})` 在 hooks 下直接返回）；`src/index.js:398`（启动自动握手）、`:5014`（poll 自动握手）、`:374`（outbox 首次发送前自动握手）都传 `{auto:true}`。
- 证据：独立探针 A2：`apply` 后 30ms `proto.checkedAt===null`，即便假鱼脑 health 返回 protocolVersion=999，也未自动进入 version/held，直到显式 `seam.runHandshake()`；B 组同理需显式握手。现有 `runtime-apply/workbench` 等带 hooks 的测试因此不会走生产启动握手/自动补投路径；若生产环境误设 `LYSMOR_TEST_HOOKS=1`，启动、轮询、outbox 预检全部不握手，只有显式 `/api/lysmor/health` 或 `lysmor_health` 才握手，期间版本不匹配的写回会进 outbox 并可能被旧鱼脑 200 接收。
- 影响：测试不能覆盖真实启动/轮询握手；环境变量泄漏到生产会静默绕过 S-30 的自动 held 路由。
- 建议：收窄开关（例如仅跳过特定测试桩计数而非跳过握手，或改用独立 env 名并启动时警告）；补一条不设 hooks（或允许 auto）的真 apply 测试覆盖「启动自动握手→999→held」与「恢复后 poll 自动补投」。

### low

**L1. 失败计数/退避进度为内存态，`rec.attempts` 从未写回**：`src/outbox.js:353` `const n = Number(rec.attempts || 0) + 1` 中记录里的 `attempts` 始终是 append 时的 0（drain 未更新记录），`attempt` 仅在闭包内存递增、进程重启归零；日志里 `window-expired after N attempts` 的 N 永远为 1，退避阶梯重启后从 1s/0.5s 重新开始。`windowMs` 仍按 `created_at` 限制总时长，故不会无限重试；建议把尝试次数写回记录或改为按 `created_at` 计算退避，日志不要输出误导性的 n。

**L2. 离线写回进 held 的设计口径偏离（详见 §3.6）**：F-01/§5.8 失败回退段写「离线→held；恢复后按序补投」，实现走 outbox（窗口内重试，>1h 进 dead）。结论：实现层可接受（与 §3.10/§5.8-3 一致），但需修订设计文档或另立卡；另离线时面板 `protocol.held.count=0`，没有「鱼脑离线」专门文案字段（仅 `protocol.reason='unreachable'`/`timeout` 与 outbox.pending）。

**L3. 「面板显示 held 计数与原因」目前仅 JSON API 暴露，无人类可见 UI 渲染**：`src/client.js` 全局搜索无 `protocol`/`held.count`/`held.warn` 消费；`/__lysmor-companion/panel`、`/outbox`、`lysmor_capabilities`、`/api/lysmor/health` 已返回数据。若验收要求面板界面实际显示告警文案，需补前端；若本卡只要求状态面暴露，可接受并登记后续。

**L4. 握手仅在启动/健康调用/约 12s poll 时刷新**：默认 poll `proactive.pollMs=6000`，每 2 tick 握手≈12s。鱼脑运行中被降级为旧协议时，在下次 poll 前 outbox 可能把写回 POST 给旧鱼脑并收到 200，旧鱼脑未必校验版本字段；建议写路径发送前/响应后校验版本或在 outbox drain 前做 freshness 检查（或缩短握手间隔）。

**L5. 3xx 响应被归为 timeout 重试**：`classifyError(null,302)` 返回 null，`drain` 中 status 非 0 → 回落 `'timeout'`；当前 `postTurn` 只返回 `{ok,status}`，若代理返回 302 会按 timeout 无限退避至窗口过期。建议 3xx 按 http 非 2xx 显式处理（或 dead/跟随重定向）。

**L6. 自定义 `refusedBackoffMs` 未套 30s 上限**：`backoffDelay('refused', n, {refusedBackoffMs:[...]})` 直接取数组值不做 `Math.min(REFUSED_CAP_MS, …)`；默认路径有上限，仅测试覆盖项/自定义选项有差异，建议同样封顶或文档说明该数组为完整覆盖。

**L7. 测试入口注释过时**：`tests/index.js:8-10` 写「node --test tests/ = 270 例（269 pass / 1 skip）」；本次实测 615 例（614 pass / 1 skip），属文档漂移（低，pre-existing 性质）。

---

## 6. 部署注意 / 未覆盖与建议

### 部署注意
1. **必须重建 lib**：当前 `lib/` 无 `brain/protocol.js`，`lib/bridge.js`、`lib/outbox.js`、`lib/index.js` 均为 M4-3 之前版本（漂移仅这 4 个文件，其余 src 与 lib 一致）；由 lead 执行 `node build.mjs` 后再加载插件，否则线上仍跑旧逻辑（无握手/held/四类错误/时间转换）。
2. **必须重启鱼脑进程**：`standalone_webchat.py` 的 `/api/health` 新增 `protocolVersion/schemaVersion`、`/api/turn` 新增 `accepted/duplicate` 与 `turn_ids.json` 持久化只在进程重启后生效。审查时本机未发现监听在 8001/8788/8791/8899 的鱼脑进程（仅 8005 在监听），未对真实运行进程做改动；若部署时旧鱼脑仍在运行，新插件握手会因 health 缺 `protocolVersion/schemaVersion` 判 `reason='version'`，所有 DSH 写回进入 held（不丢，面板 held 增长），直到鱼脑重启后下一次握手/轮询自动补投。建议部署顺序：重建 lib → 重启鱼脑（确认 `/api/health` 返回 `protocolVersion:4, schemaVersion:4`）→ 重载/重启插件 → 查 `/__lysmor-companion/outbox` 确认 `protocol.compatible=true`、`held.count` 回落。
3. 数据兼容：新增 `state/turn_ids.json`（幂等键账本，最多 5000 条）；旧插件无 key 的 `/api/turn` 仍可用；真实 `data/state/dsh_turns.jsonl` 未被本次审查改动。

### 未覆盖 / 建议补测
- 未在真实运行的鱼脑进程上做「旧进程重启前后 health/turn 行为」端到端验证（避免触碰真实数据/进程；用临时 `LYSMOR_DATA_DIR` 临时服务验证了同代码）。
- 未覆盖跨时区部署（插件 `toLocalSql` 用宿主本地时区，鱼脑 `_format_local` 用鱼脑本地时区；同机部署无问题，跨机需约定同一时区或改传 epoch/UTC）。
- 未做 held >100/7 天真实时间流逝，仅用预置/注入 now 覆盖；未做 outbox 5MB 分片滚动与 reclaim 的实测（仅代码核对常量/逻辑）；未做 held 并发 drain 的 busy 路径与 held 文件损坏行容错探针；未做 3xx/408/429/网络抖动等代理层响应集成探针（M2/L5 建议补）。
- 未做面板 UI 真浏览器截图验证（L3：client.js 无 held 渲染，仅 JSON 断言）。
- 建议随修 M1/M2/M3 补三条集成回归：冷启动离线 → 日志/分类 refused 且退避 0.5/1/2/4s；429 → 重试不 dead；held 首条 4xx → 转 dead 且后续继续补投。

### 审查脚本/备份位置
- `.tmp-m43-review/probe-protocol-outbox.mjs`、`probe_times.py`、`probe-times-send.mjs`、`probe-harness.mjs`、`probe_idempotency.py`、`mutate.mjs`、`orig/`（原始源码备份）、`dsh_turns.jsonl.bak`、`hash.txt`。