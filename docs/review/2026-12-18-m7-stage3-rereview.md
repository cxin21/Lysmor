# M7 Stage 3 返工复核报告（独立复核）
> **文档状态：review（审查/验收记录，非规范）** · 主题归口与最终状态见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)

- 日期：2026-12-18
- 复核人：`m7-rev-voice`（独立评审；未参与实现）
- 复核对象：M7 Stage 3（本地声纹 provider 桥）返工后工作树，HEAD `fc315897d99a0a85491da61d4a3e46bee052e30c`
- 对应首轮报告：`docs/review/2026-12-18-m7-stage3-review.md`
- 范围约束：本轮只新增本报告；未修改 `src/`、`tests/`、其它 docs；未 git commit。探针/日志均在 `.out/rev-m7-3-rereview/`（gitignored）与 `%TEMP%`。

## 结论

**pass**（无阻塞项；首轮全部 High/Medium 与 S3-05~S3-09 均确认关闭）。

首轮唯一 High（S3-01 跨源 probeUrl 绕过）与 3 个 Medium（S3-02/S3-03 超大 body 的 413 稳定性、S3-04 上游响应无界缓冲）已按实质修复并通过独立探针、真实 socket、定向/全量测试与变异负控复核。S3-06/S3-09 的边界观察与 S3-10 文档事项作为**不阻塞的残余 Low/Info** 记录在第 4 节，供后续加固或明确口径；不影响本次 pass 结论。

关键文件 SHA256（与实现者自述的 index/client/config 一致；负控恢复后复核一致）：

| 文件 | SHA256 |
| --- | --- |
| `dsh-plugin/lysmor-companion/src/index.js` | `BB76A11E8F4ED34B521A178FBA425AF38599E84FDDF9B9CBD39FCF91E901ABD4` |
| `dsh-plugin/lysmor-companion/src/client.js` | `B05936A74880EA73C8535A630A5E6F6DD9B97FE7A831493FED16015554B21B52` |
| `dsh-plugin/lysmor-companion/src/config.js` | `0C1E2E1A57A55D69F4DC6312BBF255FFF4CF68723BE50E95F38C4D63AA828AAE` |
| `dsh-plugin/lysmor-companion/src/turn/addressee.js` | `6874C3459F7EE6200BC6A675321C967E750AFB1369E1DF8B40419623A4410961` |
| `code/lab/voice/speaker_service.py` | `39A4824F80FC1881FF2054E559A8895902ED6AB9C25DAB804D2D095DEC33745F` |
| `dsh-plugin/lysmor-companion/tests/speaker-bridge.test.mjs` | `A7490C5B5BD1C1CBFD0CA794C1E48431895E78862DD64363652EC64570DD2880` |
| `dsh-plugin/lysmor-companion/tests/speaker-service-python.test.mjs` | `EFD4AE7857C7FEE6F77E26B8905DEC22E2A34A18DD2FD439FB4D96CD8DDC4CAB` |

## 1. 首轮问题关闭核对

| 编号/级别 | 状态 | 复核结论与关键证据 |
| --- | --- | --- |
| **S3-01 High** 控制字符 probeUrl 跨源绕过 | ✅ 关闭 | `client.js:644` 重写 `isValidSameOriginProbePath`：拒绝 C0/DEL/反斜杠，首字符 `/` 且第二字符非 `/`；有 `location` 时用 `new URL(u, location.origin)` 校验 origin/protocol/pathname；复用于 `probeSpeakerViaHttp`(665)、`collectAddresseeEvidence`(708)、`resolveBargeGateStatus`(755)、`applyGateAddresseeConfig`(840-841)。独立探针 `probe-client-rereview.mjs` **68/68 PASS**：19 个向量（`\n`/`\t`/`\r`/NUL/0x1f/DEL/反斜杠/协议相对/绝对 URL/前导空格等）在无 location 与浏览器 location+URL 两种环境均拒绝且 fetch=0；合法相对路径 `/__lysmor-companion/voice/speaker/probe`、带 query/hash 路径通过；解析后跨源与 URL 抛错均拒绝；collect/resolve/startVad 均不接收恶意 URL。测试 h1/h2/h3 覆盖同类向量。 |
| **S3-02 Medium** 真实 socket chunked 413 ECONNRESET | ✅ 关闭（>16MB 硬上限见残余 S3-R1） | `index.js:3440` 新增专用 `readProbeBody`；超 4MB 停止保存并继续丢弃到 end，不提前 destroy；413 带 `connection: close`。独立真实 TCP socket 探针 `probe-real-rereview.mjs` **26/26 PASS**：chunked 4.375MB ×10 全部收到完整 `413 E_BODY_TOO_LARGE` JSON；Content-Length 4MB+10 ×5 全 413；413 响应含 `Connection: close`；边界 CL 4MB→400、4MB+1→413；超限后正常请求仍 200 ownerScore 0.88；部分超大 body 持住时普通请求仍 <1s 成功；谎报 Content-Length 短 FIN 得 400、短 RST 清理且服务存活；不触达 sidecar。 |
| **S3-03 Medium** Python 侧车超限 body ECONNRESET | ✅ 关闭 | `speaker_service.py:264-300` 新增 `MAX_DRAIN_BYTES=32MB` 与 `_drain_body`：先读取丢弃入站体再 413。独立 `probe-python-rereview.mjs` **33/33 PASS**：4MB+10 ×10 全部 `413:E_BODY_TOO_LARGE`（无 ECONNRESET；耗时 2–22ms）；边界 4MB→400、4MB+1→413；33MB 超 drain 上限也观察到 413；/health 存活；慢速部分 5MB body 挂起时并发 /health 仍 200（<800ms），补完 body 得 413，客户端断开后服务存活。 |
| **S3-04 Medium** 代理无界缓冲上游响应 | ✅ 关闭 | `index.js:4567-4610` 拒绝非 identity `content-encoding`、CL>65536 拒绝、`getReader()` 流式累计 >65536 立即 `reader.cancel()+ac.abort()`；finally 再 cancel。独立 `probe-upstream-rereview.mjs` **11/11 PASS**：分块正常 JSON 成功；`identity` 成功；正好 65536 字节成功；65537 字节 chunked 快速 `E_SPEAKER_UNAVAILABLE` 且上游 closed；CL 70000 拒绝并关闭上游；gzip 拒绝并关闭；302 不跟随且目标 0 请求；首块 70KB 流与慢速分块流均在 <600ms 内返回 unavailable 且上游连接被关闭；上游仅发 12 字节后停住按 `serviceTimeoutMs≈600ms` abort；随后正常请求成功。 |
| **S3-05 Low** config fixes 回显 serviceUrl 凭据 | ✅ 关闭 | `config.js:322-331` 拒绝 URL 时 `from:'[redacted]'`；`336-339` 非字符串 serviceToken 同样 `[redacted]`；字符串 token 保留。独立 probe-real-rereview：POST 带 `user:pass`+`?token=` 的 serviceUrl 后响应/fixes/磁盘均不含凭据或查询串，`fixes.from='[redacted]'`、落盘空串；非字符串 `serviceToken` 对象内容不外泄、落盘空串；GET/POST 掩码 `***` 与真实 token 保留语义未回退。经复核 409 分支也复用 `saved.fixes`，由于归一化源头已脱敏，不再回显原文。 |
| **S3-06 Low** 通配 host 变异绕过 | ✅ 关闭（IPv6 回环边角见 S3-R2） | `speaker_service.py:303-318` 用 `ipaddress.ip_address`（剥 `[]`）+ `is_unspecified`/`is_loopback` 校验。探针与新增 Python 测试均验证 `::0`、`0:0:0:0:0:0:0:0`、`[::]`、`0.0.0.0`、`192.168.1.10` 均在绑定前以非 0 退出、stderr 含 `invalid --host`、无 `listening on`、不超时；`localhost` 与 `127.0.0.1` 可正常启动。 |
| **S3-07 Low** 测试盲区/假 req–res 掩盖问题 | ✅ 关闭 | 测试已收紧：`speaker-bridge.test.mjs` f 用例逐项断言精确 status/code（400 `E_AUDIO_INVALID` / 413 `E_AUDIO_TOO_LARGE` / 413 `E_BODY_TOO_LARGE`）；h9 用真实 `http.createServer` 挂载路由 handler，真实 chunked 4.375MB ×10 与 CL 超限均断言完整 413 JSON；新增 `speaker-service-python.test.mjs` 2 个用例。定向运行 146 tests 中 Python 两用例 `ok 145/146`（耗时 2.03s/3.00s）**实际执行未 skip**；全量 964 中同样 `ok`。 |
| **S3-08 Low** Python PUT /verify 返回 501 HTML | ✅ 关闭 | `speaker_service.py:166-182` 增加 do_PUT/do_DELETE/do_PATCH/do_OPTIONS/do_HEAD → 405 JSON `E_METHOD_NOT_ALLOWED`。独立探针：PUT/PATCH/DELETE/OPTIONS 均为 405 application/json JSON，HEAD 为 405 JSON 头且空 body（Content-Length>0）；GET /verify 与 POST /health 为 404 JSON；不再出现 501 HTML。 |
| **S3-09 Low** barge gate 仅校验 URL 不校验 provider | ✅ 关闭 | `client.js:828,840-841,866` 增加 `bargeGateProbeProvider`，仅 `provider==='http'` 且 URL 合法才返回 HTTP wrapper；`resolveBargeGateStatus` 仅在 `sp.provider==='http'` 时保留 probeUrl。独立 probe 引擎级验证：provider none + 合法/换行 probeUrl、provider http + 换行 probeUrl 均 fetch=0 且走旧 duck/suspend/commit；control（provider http+合法 URL）fetch=1。测试 h3/h4 覆盖；e2e 状态注入归一化正常。 |

**S3-10（Info，未在返工声称范围）**：文档仍仅存在于 `speaker_service.py` 文件头 docstring；本轮无 README/docs 变更。作为首轮 Info 备注保留，不阻塞。

## 2. 独立验证证据

### 2.1 测试

| 命令 | 结果 |
| --- | --- |
| `node --test tests/speaker-bridge.test.mjs tests/speaker-service-python.test.mjs tests/config.test.mjs tests/barge-gate.test.mjs tests/addressee-wiring.test.mjs tests/addressee.test.mjs tests/m5-wiring.test.mjs tests/speak-cap.test.mjs`（cwd `dsh-plugin/lysmor-companion`） | **146 tests / 146 pass / 0 fail / 0 skipped**（约 4–8s；Python 2 用例实际执行，非 skip） |
| `node --test tests/`（日志 `.out/rev-m7-3-rereview/full-test.log`） | **964 tests / 963 pass / 1 skip / 0 fail**，exit 0，约 65.7s。唯一 skip 为与本功能无关的固有集成用例 `集成：真实会话目录（仅 LYSMOR_SESSION_DIR 时） # SKIP 未设置 LYSMOR_SESSION_DIR` |
| 负控恢复后复跑定向 8 文件 | **146/146 pass / 0 fail / 0 skipped**；测试前后 `speaker_service` Python 进程均为空 |

全量测试前后查询 `Win32_Process` 中 `CommandLine` 含 `speaker_service` 的 Python 进程：before/after 均为空，无残留侧车进程；Py 测试内 stopSidecar 后端口关闭也由探针验证。

### 2.2 独立探针（均为本轮实际运行，日志在 `.out/rev-m7-3-rereview/`）

| 探针 | 结果 | 说明 |
| --- | --- | --- |
| `legacy/probe-http.mjs`（上轮原脚本） | **54/54 pass** | 代理成功/协议、失败矩阵、score/ownerScore、重定向不跟随、超时/abort/无残留 timer、配置门控零外部请求、session/audio/body 校验。 |
| `legacy/probe-real.mjs`（上轮原脚本） | **18/18 pass** | 真实 socket：chunked 4x 全 413、CL 4x 全 413，`INFO ... echoes credential URL=false`（已脱敏），`/voice/status` 字段精确无泄漏，GET/POST `/config` token 掩码与空串语义正常。 |
| `probe-client-rereview.mjs`（适配上轮 probe-client：补全 validator slice、将旧漏洞预期改为拒绝预期） | **68/68 pass** | S3-01 19 向量×两种环境拒绝 fetch=0；collect/resolve/startVad/引擎级 S3-09；合法相对路径与 https location 通过；g1-g4 既有回归全部通过。 |
| `probe-real-rereview.mjs`（适配上轮 probe-real 并扩展） | **26/26 pass** | 状态/config 脱敏 + S3-05；真实 TCP socket：chunked 4.375MB ×10、CL 4MB+10 ×5、边界、16MB 精确 413、慢/部分请求不阻塞、谎报 CL；结果见第 4 节 S3-R1。 |
| `probe-upstream-rereview.mjs`（新增） | **11/11 pass** | S3-04 cap 边界 65536/65537、CL/gzip/redirect/identity、快速流/慢速流 cancel、stall timeout、abort 后恢复。 |
| `probe-python-rereview.mjs`（新增） | **33/33 pass** | S3-03/06/08 + 边界/超 32MB/慢 body 并发；10×413 无 reset；wildcard 全部拒绝；方法 405 JSON。 |

**旧探针说明（复跑记录）**：`legacy-probe-client.log` 仍按首轮旧漏洞写断言（4 条 SEC 期望 fetch 恶意 URL、1 条 collect 期望调用），且旧 slice 起点 `resolveBargeGateStatus` 未包含新增 `isValidSameOriginProbePath`，故 exit 1 属**旧预期过期**而非回归；已由 `probe-client-rereview.mjs` 68/68 替代验证。`legacy-probe-python.log` 仅 3 条旧预期过期（stdlib 白名单未含 `ipaddress`；stderr 正则仍等 `/error: --host/` 而新消息为 `invalid --host ...`），其超限 6× 已全 413；已由 `probe-python-rereview.mjs` 33/33 替代验证。

### 2.3 变异负控（真改源码 → 真红 → 恢复；脚本 `.out/rev-m7-3-rereview/negative-controls.mjs`，结果 `negative-controls-rereview.json`，日志 `neg-nc-*.log`）

| 负控 | 变异 | 触发的测试/失败原因 | 退出码/失败数 | 恢复后 SHA 一致 |
| --- | --- | --- | --- | --- |
| NC-a | `client.js` 删除控制字符/反斜杠两行检查，退回两字符 `/` 检查 | `h1|h2|h3` 全红（控制字符 probeUrl 用例失败） | exit 1 / fail 3 | ✅ `B059...1B52` |
| NC-b | `index.js` `readProbeBody` 超 max 时改回 `req.destroy()` | `h9` 真实 socket chunked 超限红：`fetch failed`（连接被毁） | exit 1 / fail 1 | ✅ `BB76...D4` |
| NC-c | `index.js` 删除流式 `total>65536` 的提前 cancel/abort/throw | `h8` 红：`chunked 超限应快速返回（实际 2004ms）` | exit 1 / fail 1 | ✅ `BB76...D4` |
| NC-d | `config.js` `serviceUrl` fix 的 `from` 改回原始 `from` | `h7` 红：响应 `body.includes('user:pass')` 为 true（expected false） | exit 1 / fail 1 | ✅ `0C1E...8AAE` |

4/4 均真实生效并恢复（`allRed=true, allRestored=true`），恢复后关键文件哈希与复核开始时一致，复跑定向 146/146 全绿。

## 3. 新引入问题/回归检查

- `readProbeBody` 正常路径、Content-Length 边界、chunked 4MB–16MB、慢/部分 body、谎报 CL 的 FIN/RST、>16MB 硬上限均已实测（见 2.2 与 S3-R1）；无事件循环阻塞，后续正常请求 200。
- `readProbeBody` 在请求中途 RST/FIN 情况下服务存活、无崩溃、无未处理拒绝；测试与探针结束后无挂起/残留进程。
- 流式 reader：正常/identity/精确 65536 字节成功，超限 chunked/CL/gzip/redirect/stall 全部按预期 unavailable；`reader.cancel()`/`ac.abort()` 后上游连接均被关闭（`rec.closed/aborted=true`），随后正常请求成功。
- client 的浏览器 `location + new URL` 路径用合法 origin 验证：正常同源相对路径、带 query/hash 相对路径通过；跨源、协议相对、控制字符、非法 origin、URL 抛错拒绝；无 location 的环境同样拒绝控制字符向量。
- Python drain：大 body 读取快速（10 次 4MB+10 总耗时约几十 ms 内，逐次 2–22ms），`/health` 并发不受阻，服务在超限/33MB/断开后存活；无残留进程。
- 未发现实现者修改测试断言来掩盖缺陷：f 断言较首轮明显收紧；h8/h9/h7 为新增/强化断言；新增 Python 测试实际执行。旧探针中过期的预期已在 2.2 说明。

## 4. 残余风险与观察（均不阻塞本阶段 pass）

| 编号 | 级别 | 事实与证据 | 影响/建议 |
| --- | --- | --- | --- |
| **S3-R1** | Low（非阻塞） | S3-02 的 >16MB 硬上限分支（`index.js:4512-4517`：`cl > MAX_PROBE_HARD` 时 `req.resume()` 后立即 `sendJson 413`）在真实 socket 全量上传 16MB+10 时客户端观测为 `ECONNRESET`、recv=0、无 JSON；`http.request` 同样 `ECONNRESET`。而 CL 恰好 16MB、CL 4MB+10、chunked 16MB+10 均完整收到 413 JSON。 | 4MB–16MB（合法 probe 上限约 3–4MB）已可靠；仅恶意 >16MB 不可得到 413 JSON，内存与事件循环仍有界。建议在文档/实现口径明确“>16MB 强制断开”，或如需 413 则先有界 drain 到硬上限后再响应并接受客户端可能重置；非本次 pass 阻塞项。 |
| **S3-R2** | Low（非阻塞） | S3-06 的 `_validate_host` 用 `ipaddress` 放行任意 loopback；实测 `--host ::1`、`[::1]` 通过校验但 `ThreadingHTTPServer` 为 AF_INET，启动即 `socket.gaierror` traceback 退出 1，未监听。`localhost`/`127.0.0.1` 正常。 | 无安全暴露（仅回环且启动失败），属错误处理/文档边角。建议拒绝 IPv6 host 或在 `__init__` 设置 `address_family=AF_INET6`/`server_bind` 兼容；不影响 wildcard 绕过关闭结论。 |
| **S3-R3** | Low/Info（非阻塞） | Python `_drain_body` 无单连接读超时；慢速/半开声明 >4MB 的本地客户端可让一个 `ThreadingHTTPServer` daemon 线程停在 `rfile.read` 直到对端发送或断开；并发 `/health` 仍正常（探针验证 200 <800ms），服务在断开后存活。 | 侧车默认仅绑定 127.0.0.1，属本地可用性加固项；可为 handler 设 `timeout` 或限制并发/读取超时；不影响 S3-03 关闭。 |
| **S3-R4** | Info | 流式读取在 Node 22 走 `upstream.body.getReader()`（探针已覆盖）；若未来/自定义 fetch 无 `getReader`，回退 `arrayBuffer()/text()` 仍是读完再验长度（`index.js` 回退分支）。 | 当前受支持运行时不可达；作为信息记录，非阻塞。 |
| **S3-R5** | Info | `collectAddresseeEvidence` 作为内部 helper 只看 `probeUrl` 合法性，不单独看 `provider`；生产路径 `startVad` 经 `resolveBargeGateStatus` 在 provider≠http 时已把 probeUrl 清空，探针验证注入引擎后 fetch=0。 | 无生产可达绕过；若未来直接以未清洗 opts 调内部引擎，可让 collect 再校验 provider 作为纵深防御；非阻塞。 |
| **S3-10** | Info | 文档仍仅在 `speaker_service.py` docstring；未更新 README。 | 首轮 Info，未要求本轮修复；不阻塞。 |

## 5. 交接备注

- 本轮工作树仅新增本报告；原有 8 个修改跟踪文件 + `code/lab/voice/speaker_service.py`、`tests/speaker-bridge.test.mjs`、`tests/speaker-service-python.test.mjs` 与报告文件状态保持不变；未提交 git。
- `lib/` 仍未重建（按流程由 lead 在 pass 后重建并校对 src↔lib 一致性）；真实模型/EER/ROC/许可仍按设计未实测，缺依赖降级路径已验证。
- 负控临时改动均已恢复并复核哈希；探针脚本/日志位于 `dsh-plugin/lysmor-companion/.out/rev-m7-3-rereview/`（gitignored）。
