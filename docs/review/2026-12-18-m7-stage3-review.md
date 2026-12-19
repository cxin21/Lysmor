# M7 Stage 3（本地声纹 provider 桥 / HTTP 侧车契约）独立审查报告
> **文档状态：review（审查/验收记录，非规范）** · 主题归口与最终状态见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)

- 日期：2026-12-18
- 审查者：独立子代理 `m7-rev-voice`
- 审查范围：`dsh-plugin/lysmor-companion` 与 `code/lab/voice/speaker_service.py` 未提交工作树，HEAD `fc315897d99a0a85491da61d4a3e46bee052e30c`
- 设计基线：`docs/research/2026-12-18-m7-improvements-design.md` Stage 3（L62-L75）及基线声明（L3）
- 变更文件：`src/config.js`、`src/index.js`、`src/client.js`、`src/turn/addressee.js`、`tests/speaker-bridge.test.mjs`（新）、`tests/config.test.mjs`、`tests/barge-gate.test.mjs`、`tests/addressee.test.mjs`、`tests/index.js`、`code/lab/voice/speaker_service.py`（新）
- 声明边界：本机无 WeSpeaker 模型、onnxruntime、librosa；本审查不宣称已实测真实声纹、EER/ROC 或识别准确率，模型/权重许可仍由接入方核实；本结论仅覆盖 Stage 3 配置、桥接契约、客户端回退、侧车脚本的缺依赖降级与契约行为。

## 结论

**needs_revision**。

核心链路大部分按设计落地并通过定向/全量测试、独立探针与负控：配置默认值与归一、`/config` token 脱敏与 `***` 回写保留、`/voice/status` 仅下发 `provider`/`probeUrl`、端点 provider 门控与代理协议（Bearer/`{audio,sampleRate:16000}`/`ownerScore`/`score`/超时 abort/redirect 不跟随/错误统一 `200 E_SPEAKER_UNAVAILABLE`）、客户端 window provider 优先/HTTP 回退/超时 null/startVad 注入、barge gate 复用同一 HTTP probe、Python 缺依赖优雅降级与 owner-only 过滤等均实测通过。

但存在 1 个 **High** 安全校验绕过（客户端 `probeUrl` 同源校验可被 ASCII 控制字符绕过为跨源 URL）以及 3 个 **Medium** 契约/健壮性缺陷（插件端点 chunked 超限请求连接重置而非 413、Python 侧车超限 413 概率性退化为 ECONNRESET、上游响应体上限在整段读完后才检查导致无界缓冲），另有若干 Low 项。按阶段门禁，需返工修复 High/Medium 并补回归测试后再审。

## 1. 问题清单

### High

#### S3-01 客户端 `probeUrl` 同源校验可被 ASCII 控制字符绕过（跨源音频外发）
- 位置：`dsh-plugin/lysmor-companion/src/client.js` L644-L646（`isValidSameOriginProbePath`）、L711-L721（`collectAddresseeEvidence` 取 `o.probeUrl`/`o.addressee.speaker.probeUrl` 并调用）、L742-L744（`resolveBargeGateStatus`）、L817（`applyGateAddresseeConfig`）。
- 现象：校验只检查 `charAt(0)==='/'` 且 `charAt(1)` 不是 `/` 或 `\`。WHATWG URL 解析器会先移除 URL 中的 ASCII tab/LF/CR（U+0009/U+000A/U+000D），随后 `//evil.example/x` 被解析为协议相对跨源地址。
- 独立证据：
  - `new URL('/\n/evil.example/x','http://127.0.0.1:60967/').href` → `http://evil.example/x`；`'/\t/evil.example/x'`、`'/\r/evil.example/x'`、`'/\t\\evil.example/x'` 同样解析为 `http://evil.example/x`（probe-client.mjs 实测）。
  - VM 探针 `probeSpeakerViaHttp('/\n/evil.example/x', ..., 'session-secret', 150)` 通过校验并实际调用 `fetch`；`collectAddresseeEvidence` 与 `startVad`（经 `resolveBargeGateStatus`）均把该值接受并传入引擎 opts（probe-client.mjs 的 SEC 检查全部命中）。在真实浏览器中该 fetch 会按文档 base URL 解析为 `http://evil.example/x`，把 base64 WAV 与 session 发往攻击者源。
- 违反：设计 L72「probeUrl（同源路径）」「客户端只打同源插件端点」与本次审查重点「client probeUrl 注入是否可被 status 中恶意跨域 URL 利用（同源校验）」。虽然当前 `/voice/status` 服务端只输出固定常量或空串，但该函数与 `resolveBargeGateStatus` 的设计目的正是把 status/opts 当作不可信输入做纵深防御，校验必须成立。
- 修复要求：抽出单一校验函数供三处复用：拒绝任何 C0 控制字符（`[\u0000-\u001f\u007f]`）与反斜杠（至少拒绝控制字符与 `\`），并进一步用 `new URL(u, origin)` 验证解析后 `origin === location.origin`、协议 http/https、路径以 `/` 开头（非 `//`）；不可只在原始字符串上查第 2 个字符。
- 回归测试：在 `tests/speaker-bridge.test.mjs` 增加 `'/\n/evil.example/x'`、`'/\t/evil.example/x'`、`'/\r/evil.example/x'`、`'/\t\\evil.example/x'` 必须被 `probeSpeakerViaHttp`、`collectAddresseeEvidence`、`resolveBargeGateStatus`、`startVad` 拒绝且 `fetch` 调用数为 0 的断言（负控：回退到当前校验时这些用例必红）。

### Medium

#### S3-02 插件端点 chunked 超大 body 返回连接重置（ECONNRESET）而非 413 JSON
- 位置：`src/index.js` L3426-L3437（`readRawBody` 超限时 L3432 `req.destroy()` 后 reject）、L4477-L4479（probe 路由 catch 后写 413）、L4475-L4476（仅对已知 Content-Length 预检）。
- 现象：带 `Content-Length: 4MB+` 的请求 4/4 返回 `413 {ok:false,code:'E_BODY_TOO_LARGE'}`；但 `Transfer-Encoding: chunked` 超过 4MB 时 `readRawBody` 先 `req.destroy()` 销毁 socket，`sendJson(413)` 无法送达，客户端 4/4 得到 `ECONNRESET`。仓库测试未发现，因为 `tests/helpers/harness.mjs` L60 把 `req.destroy` 设为 no-op，`tests/speaker-bridge.test.mjs` L403-L405 仅用假 req 断言 `[400,413]`。
- 违反：设计 L69「长度上限…超限 413/400」及审查重点「大 body 处理是否真的返回 413 而不是挂起/连接重置」。服务未挂起/崩溃（后续正常请求仍 200，sidecar 未收到请求），但协议层不可靠。
- 修复要求：超限时不要把请求 socket 直接销毁。建议 `readRawBody` 在超限时摘除 data 监听并 reject（不 destroy）；probe 路由捕获到超限后返回 413 并带 `Connection: close`，随后 `req.resume()` 丢弃剩余 body（或仅在请求体读取完成/响应 flush 后再优雅关闭），避免未读数据触发 RST；必要时为该路由使用独立的带 drain 上限的读取器。
- 回归测试：用真实 Node `http.createServer` 挂载捕获的 handler，发 chunked >4MB 请求断言收到 413 JSON 且后续请求可用；同时保留 Content-Length 预检用例。

#### S3-03 Python 侧车超大 body 的 413 概率性退化为 ECONNRESET
- 位置：`code/lab/voice/speaker_service.py` L239-L261 `_read_body()`（L249-L252 `Content-Length > MAX_BODY_BYTES` 时置 `self.close_connection = True` 并直接 raise，不读取/不丢弃请求体）、L172-L179 写 413。
- 现象：对 `Content-Length: 4MB+10` 重复 6 次，客户端结果 `["ECONNRESET","ECONNRESET",413,"ECONNRESET",413,413]`（3/6 重置）；服务仍存活，后续 `/health` 200。原因是 `_send(413)` 后 handler 立即 close，而 socket 接收缓冲尚有未读 body，Windows 下关闭触发 RST，可能丢弃已写出的 413。
- 违反：设计 L73/L11「413 body 超过 4MB」与「超大 body 行为」可依赖的 413 契约。
- 修复要求：对可预期的超限请求，在关闭前读取并丢弃请求体（可设 drain 上限如数 MB，超上限再强制关闭并接受重置），或先发送并 flush 413 响应、半关闭写端并在短超时内排空入站数据后再关闭，确保客户端稳定收到 413。
- 回归测试：真实客户端循环发送 4MB+ 超限 body（如 10 次）断言全部收到 413 `E_BODY_TOO_LARGE` 且服务存活；可用本次探针的循环脚本作为回归基线。

#### S3-04 上游响应体大小上限在完整缓冲后才检查（无界内存读取）
- 位置：`src/index.js` L4520-L4524。先检查声明的 `content-length` > 65536，然后 `const text = await upstream.text()` 整段读入内存，之后才检查 `text.length > 65536`。
- 现象/风险：上游若使用 chunked（无 content-length）、声明较小的 content-length、或 gzip/br 解压后体积膨胀，`upstream.text()` 会在 `serviceTimeoutMs`（最高 5000ms）内无上限地把响应体缓冲进内存，之后才拒绝。本机回环吞吐足以在数秒内放大内存占用。审查重点明确要求「响应体大小上限」。
- 修复要求：改为流式读取 `upstream.body.getReader()`（或等价异步迭代），累计字节数超过 65536 立即 `reader.cancel()`/`ac.abort()` 并返回 `E_SPEAKER_UNAVAILABLE`；拒绝或限制压缩编码；读取时统一按字节上限校验（避免多字节字符边界问题）。
- 回归测试：假侧车用 chunked 持续推送 >65536 字节（不设或谎报 content-length）断言响应及时 unavailable、上游连接被取消、内存不随响应增长；补充 `content-length > 65536` 已覆盖。

### Low

#### S3-05 `/config` 归一 fixes 回显被拒绝的 serviceUrl（含内嵌 user:pass 凭据）
- 位置：`src/config.js` L326-L329（L328 `fixes.push({ key: 'addressee.speaker.serviceUrl', from, to: next })`）；该 fixes 会进入 `POST /config` 成功响应（`src/index.js` L3649）与 409 响应（L3636）。
- 证据：独立探针向 `POST /config` 提交 `serviceUrl: 'http://user:pass@127.0.0.1:59999/verify'`，归一正确落盘为空并通过校验，但响应 `fixes` 原样包含 `from: "http://user:pass@127.0.0.1:59999/verify"`，响应体包含 `user:pass`。虽然是调用方自己提交的值，但设计明确拒绝带凭据 URL，且审查重点要求错误响应/日志不回显 URL/token；带凭据 URL 被回显在响应/可能的日志中不妥。
- 修复要求：对 `serviceUrl` 的 fix 不要回显原始值（或把 userinfo 替换为 `***` / `[redacted]`）；`serviceToken` 非字符串的 fix 也避免回显任意对象内容；确保 409 分支沿用同一脱敏 fix。
- 回归测试：POST /config 带 `http://user:pass@host` 断言响应体与 fixes 不含 `user:pass`，同时磁盘/响应 config 的 serviceUrl 为 `''`。

#### S3-06 Python 侧车 wildcard host 黑名单仅匹配字面量，等价写法可绑定全部接口
- 位置：`code/lab/voice/speaker_service.py` L269。
- 证据：`args.host.strip() in ("", "0.0.0.0", "::", "[::]")` 只拒绝这 4 个字面量；`socket.getaddrinfo('0:0:0:0:0:0:0:0', 0, AF_INET6)` 与 `'::0'` 均解析为 `::`（本机实测输出 `::`/`::`），因此 `--host 0:0:0:0:0:0:0:0` 或 `--host ::0` 会绕过检查并绑定 IPv6 通配地址，暴露出无鉴权的 `/verify`（音频推理）到局域网，与脚本 docstring「仅本机可访问」与「refuse wildcard 0.0.0.0/::」不符。
- 修复要求：用 `ipaddress.ip_address`（剥离 `[]` 后）解析 host，拒绝 `is_unspecified`（0.0.0.0/:: 及所有等价写法）；默认仅允许 loopback，非 loopback 如需支持应显式开关并提示风险。
- 回归测试：CLI 拒绝 `::0`、`0:0:0:0:0:0:0:0`、`[::]`、`0.0.0.0`。

#### S3-07 测试质量与覆盖缺口（不放松既有断言，但存在弱断言/假 HTTP 盲区/无自动化 Python 测试）
- `tests/speaker-bridge.test.mjs` L403-L405 的超大 body 用例走 fake req/res（`tests/helpers/harness.mjs` L60 `req.destroy = () => {}`），无法覆盖真实 socket 下 chunked 超限的连接重置（S3-02）；L404 接受 `[400,413]` 较设计更宽。
- `tests/speaker-bridge.test.mjs` L386-L387 对 audio 超长/超字节接受 `[400,413]`，而设计要求明确超限 413（当前实现确为 413，断言可收紧）。
- `tests/speaker-bridge.test.mjs` L239-L240 注释「无 token 时不带 authorization 头」但断言行仍带 Bearer（真正无 token 断言在 L250）；仅注释误导。
- 测试标题「harness 真 HTTP」实际指 sidecar 为真实 Node HTTP、插件路由为 harness 合成 req/res；真实 socket 语义（413、chunked、连接复用）未被仓库测试覆盖。
- `tests/*.mjs` 中无任何 Python 侧车自动化测试（grep `speaker_service` 命中 0；设计 L74 列出的 py_compile 与缺依赖运行仅体现在实施者自述与本报告独立探针中）。建议至少在测试/脚本中固化 Python 语法与缺依赖降级、超限 413、临时文件清理检查（可用系统 Python 或跳过标记）。
- 缺口还包括：上游重定向不跟随（实现已正确，但无用例）、上游响应体上限/分块超限（S3-04）、控制字符 probeUrl 绕过（S3-01）、Python 413 稳定性（S3-03）。
- 既有测试适配检查：`addressee.test.mjs` 仅同步默认值期望；`barge-gate.test.mjs` 仅给期望对象补 `provider:'none', probeUrl:''`，未放宽行为断言；`config.test.mjs` 尾部新增 1 个测试，无删除/放宽。

#### S3-08 Python 侧车非 GET/POST 方法返回 501 HTML 而非 JSON 错误
- 位置：`code/lab/voice/speaker_service.py` L142-L171 仅实现 `do_GET`/`do_POST`；`BaseHTTPRequestHandler` 默认对 `PUT/DELETE/PATCH/OPTIONS` 返回 501 HTML。
- 证据：独立探针 `PUT /verify` 收到 `501` 且 body 为 `<!DOCTYPE HTML>...`；服务未崩溃，随后 `/health` 200。
- 影响：低；不违反设计明文（仅定义 GET /health、POST /verify），但 API 契约与 JSON 风格不一致，客户端/监控解析会失败。
- 修复建议：增加 `do_PUT/do_DELETE/do_PATCH/do_OPTIONS` 返回 `405` JSON（或统一在 `do_*` 外做方法分派，非 GET/POST 一律 `405 {ok:false,code:'E_METHOD_NOT_ALLOWED'}`）。

#### S3-09 客户端 HTTP probe 触发面与重复探测（观察/加固项）
- 位置：`src/client.js` L837-L846 `getSpeakerProvider()` 只检查 `bargeGateProbeUrl` 非空，不回查 `provider === 'http'` 或 `enabled`；L953 `maybeStartGateProbe` 与 L1060 `sendFinal` 的 `collectAddresseeEvidence` 都会调用 `probeSpeakerViaHttp`。
- 现状：当前服务端 `/voice/status` 仅在 `provider==='http' && enabled && serviceUrl 合法` 时下发 probeUrl，因此正常链路无异常；但若 status 被篡改或未来来源变化，barge gate 仍会按 probeUrl 探测（端点本身会再拒绝，返回 unavailable→unknown→旧行为，安全影响低）。播放态说话且 ASR 成功（或失败但 `sendFinal` 先启动 collect）时，同一句会产生 2 次 HTTP POST（gate 300ms 一次 + 证据采集一次），与 Stage 1 window provider 的两次探测行为一致，属既有设计权衡而非回归。
- 建议：客户端 `getSpeakerProvider`/`applyGateAddresseeConfig` 同时校验 `provider==='http'`；若希望减少重复请求，可缓存本段 gate 结果供证据复用（需同步评估 WP-B 证据完整性），当前可仅记录观察。

#### S3-10 文档与部署说明位置（信息项）
- 设计 L73 要求「文档写清安装与启动命令及许可由接入方核实」。当前仅在 `code/lab/voice/speaker_service.py` 文件头 docstring L13-L23 写了 `pip install onnxruntime librosa soundfile`、模型/登记路径、启动命令与「许可由部署方核实/未实测 EER/ROC」声明；未另建 README/文档。若以 docstring 视为文档，则满足最低要求；建议在 Stage 3 合入时同步在 `code/lab/voice/` 或用户文档补一节，避免只藏在源码头部。

### 信息项（非缺陷）
- `src/*` 未重建 `lib/*`：本阶段按流程由 lead 在 pass 后重建并核对 src↔lib 41/41；本次审查的未提交工作树中 `lib` 仍为旧版，运行态 `package.json` main 指向 `lib/index.js`，合入前必须重建。
- 未发现 audio/token 经 `/voice/status`、端点响应或 `/config` 的 meta/fishSync 泄漏（端点响应仅 `{ok,ownerScore}` 或 `{ok:false,code}`；`/config` 的 `serviceToken` 非空返回 `***`、空串保持 `''`、`POST ***` 保留真实 token 且不落盘 `***`；`/config` 配置对象本身会返回 `serviceUrl`，它不是敏感字段且设计只要求 `/voice/status` 不出现 serviceUrl/token——符合设计）。
- 端点 `audio` 校验严格：base64 长度必须为 4 的倍数且字符集/填充合法；decoded >2,000,000 或 chars >3,000,000 均 413；WAV 头校验 RIFF/WAVE；所有非法请求均未触达 sidecar（独立探针验证）。
- 超时链路：`serviceTimeoutMs=137ms` 独立探针实测 ~137ms 返回 `200 E_SPEAKER_UNAVAILABLE`，上游连接被 abort/关闭，成功与超时路径均无残留 137ms 定时器；`finally` `clearTimeout` + `ac.abort()` 正确。
- 客户端 `probeSpeakerViaHttp` 失败矩阵（fetch reject / 同步 throw / 非 2xx / json 同步或异步 throw / `ok:false` / ownerScore 越界、字符串、null、NaN、Infinity）全部返回 `null` 不 throw；边界 0/1 接受；超时约预算返回 null 且调用 abort；window provider 存在时 fetch 调用数 0（优先 window）；barge gate other/owner/unknown 三态行为经独立 VM 探针实测符合设计。

## 2. 设计逐条对照

| 设计项（L62-L75） | 结果 | 证据/偏差 |
| --- | --- | --- |
| 配置：`provider` 'none'\|'http' 默认 none；`serviceUrl` 默认 ''；`serviceToken` 默认 ''；`serviceTimeoutMs` 默认 800（100..5000 整数）；沿用 `enabled`/`probeTimeoutMs` | 通过 | `config.js` L51/L210/L309-L354；`turn/addressee.js` L19-L22；`config.test.mjs` 新用例；定向 141/141、全量 959/958 pass/1 skip/0 fail |
| 配置归一/BOOL/字符串清理：provider 非法回落 none+fix、URL 仅 http(s) 无凭据、token 非字符串回落 ''、timeout 夹取/取整/非数字回落；`DEFAULTS` 与 `ADDRESSEE_DEFAULTS` 一致 | 通过 | 独立探针 d 的 ftp/user:pass 均归一为空且零外发；`DEFAULTS.addressee === ADDRESSEE_DEFAULTS` 由 config.test 断言；注意 S3-05 fixes 回显 URL 凭据（Low） |
| 配置 API 脱敏：GET `/config` 的 `serviceToken` 为 `***`（非空）/空串保持 ''；POST 回传 `***` 保留原 token 不落盘 `***`；meta/fishSync 不泄漏 | 通过 | 独立探针：GET 脱敏、POST `***` 后磁盘仍为 `tok-secret`、POST 空串清空、GET 空串仍 ''；meta/fishSync 不含 token；注：S3-05 是 fixes 回显被拒绝 URL，不是 token 字段泄漏 |
| 端点：`POST /__lysmor-companion/voice/speaker/probe` 经 guardRoute；仅 POST；session 已绑定且活跃（未绑定 503 E_NO_BIND，缺失 400）；audio 字符串/base64 ≤3,000,000/decoded ≤2,000,000/WAV RIFF+WAVE；JSON 失败/数组 400 | 通过 | 独立 probe-http e 全项通过；guardRoute 使用现有 middleware（跨源/CSRF 由既有守卫处理，未改动） |
| 超大 body 413/400 不挂起/不崩 | **部分通过（S3-02）** | Content-Length >4MB 真实 socket 4/4 返回 413 JSON；chunked >4MB 真实 socket 4/4 `ECONNRESET`（readRawBody 先 destroy）；服务仍存活、sidecar 0 请求；harness 用例因 fake req.destroy no-op 未覆盖 |
| provider 判定：`addressee.enabled!==false && speaker.enabled!==false && provider==='http' && isValidSpeakerServiceUrl(serviceUrl)`，否则 200 `{ok:false, code:'E_SPEAKER_UNAVAILABLE'}`；不向未授权地址请求 | 通过 | 独立探针 d 六种关闭/非法配置均 200 unavailable、sidecar 请求数 0、fetchCalls 无 sidecar；serviceUrl 校验拒绝 ftp/user:pass/非 URL/空 |
| 代理：POST serviceUrl，content-type application/json，body `{audio, sampleRate:16000}`，非空 token 加 `authorization: Bearer <token>`，AbortController serviceTimeoutMs；接受 `{ok:true,score 0..1}` 或 `ownerScore 0..1`；非 2xx/超时/非法 JSON/越界 → 200 unavailable；成功 → 200 `{ok:true,ownerScore:score}`；响应/日志不回显 audio/token | 通过（响应体上限见 S3-04） | 独立 probe-http a/b/c：协议、Bearer、无 token 不发头、score/ownerScore、both 优先 score、12 种坏上游全部 unavailable、302 不跟随且目标 0 请求、超时 abort/定时器清理；响应无 token/audio 回显；S3-04 为声明响应上限的缓冲缺口 |
| `/voice/status` 的 `addressee.speaker` 增加 `provider`/`probeUrl`；仅 provider http && enabled 时给插件路径；不给 serviceUrl/token | 通过 | 独立 probe-real：provider http + token + serviceUrl 时 status.speaker 字段精确为 `{probeTimeoutMs,rejectThreshold,provider,probeUrl}`，body 无 token/serviceUrl/host；provider none/URL 非法/speaker/addressee disabled 时 probeUrl ''（测试 g/探针 d） |
| 客户端 `startVad` 读 `probeUrl` 并传 `createWorkletVadEngine`；`collectAddresseeEvidence` window provider 优先，否则 opts.probeUrl（或 `addressee.speaker.probeUrl`）内置 HTTP probe：encodeWav→base64 POST 同源相对路径，timeout probeTimeoutMs；成功需 ok+ownerScore 有限→`{ownerScore,wakeWord:false}`；失败/超时/非法→null/false 不 throw | 功能通过，**同源校验部分失败（S3-01）** | 独立 probe-client g1/g2：DM 探针成功/11 种失败/null/超时 abort/非法 URL 拒绝、collect 两路径、window 优先 fetch=0、失败/超时回退 null/false、session 传递；但控制字符混淆 URL 绕过同源校验（S3-01） |
| barge gate（Stage 1）provider 复用同一探测入口（window provider 或 probeUrl 两路统一） | 通过（附观察 S3-09） | 独立 probe-client g4：HTTP other → 只 duck 不 suspend/commit；owner → suspend+commit 时序；unknown(fetch reject) → 旧 suspend+commit；window provider 存在时 fetch=0；同一 `probeSpeakerViaHttp` 入口；重复探测观察见 S3-09 |
| Python 侧车：stdlib `http.server` + 现有 `speaker_lib`；GET /health `{ok:true,available:bool,reason?}`；POST /verify `{audio}` base64 WAV → 临时 wav → `SpeakerEncoder.embed_wav` → 与 `people/voices.npz` 中 owner 向量 cosine → `{ok:true,score}`；依赖缺失/模型/登记缺失优雅 `{ok:false,code:'E_SPEAKER_UNAVAILABLE',error}`；/health available:false + reason；文档写安装/启动/许可；本机无法真跑模型只做语法/缺依赖降级 | 部分通过（S3-03、S3-06、S3-08） | 语法编译 OK，顶层 import 全 stdlib（lazy import speaker_lib/numpy）；真实环境 `/health` `{ok:true,available:false,reason:"missing_dependency:librosa"}`、`/verify` 200 unavailable；独立 fake-deps 探针（临时副本+fake speaker_lib）验证 owner-only 过滤（friend 忽略）、cosine 0.7071、负值夹 0、异常/并发/临时 wav 清理（400ms 后无残留）、缺模型 reason missing_model；超限 413 概率性 ECONNRESET（S3-03）、IPv6 等价通配绕过（S3-06）、PUT 501 HTML（S3-08） |
| 测试 `tests/speaker-bridge.test.mjs`：真 harness + 假侧车 Node http；score/ownerScore、500/超时/非法 JSON/越界→ok:false、provider none/缺 serviceUrl 零外发、未绑定拒绝、超大 audio 拒绝、token 头正确且响应不泄漏、/voice/status 不泄漏、客户端 VM 成功/失败/超时回退、window 优先；Python py_compile + 缺依赖运行 | 部分通过（S3-07） | 仓库 13/13 通过且测试真实启动 Node HTTP sidecar（但插件路由为 harness 合成 req/res）；覆盖大部分设计用例；缺口：真实 socket chunked 413、控制字符 probeUrl、redirect、上游响应流上限、Python 自动化测试；弱断言/注释见 S3-07 |
| 负控：a) 删除 provider http 分支→成功用例红；b) 不校验 score 范围/超时→非法/超时用例红；c) 客户端 probe 失败不回落 null/抛错→VM 用例红；恢复 sha 一致 | 通过 | 本报告 §3.3 独立执行 4 组负控（NC1 provider 分支、NC2 score 范围、NC3 session 绑定、NC4 客户端非 2xx 回退），全部真红、恢复后 sha256 相等并重跑绿；客户端超时 abort 路径由探针实测覆盖（见 §3.2） |
| 非目标：不改 barge.js 常量、不新增模型权重、不做每帧 ONNX；真实 EER/ROC/模型许可不在本轮验收、不宣称已实测 | 遵守 | `src/barge.js` 未改；无模型文件新增；脚本 docstring 明确未实测 EER/ROC；本报告不宣称真实声纹准确率 |

## 3. 独立验证证据

### 3.1 仓库测试（本人亲自运行）
- 定向：`node --test tests/speaker-bridge.test.mjs tests/config.test.mjs tests/barge-gate.test.mjs tests/addressee-wiring.test.mjs tests/addressee.test.mjs tests/m5-wiring.test.mjs tests/speak-cap.test.mjs`（cwd `dsh-plugin/lysmor-companion`）
  → **141 tests / 141 pass / 0 fail / 0 skip**（exit 0，约 1.74s）。
- 单文件：`node --test tests/speaker-bridge.test.mjs` → **13 tests / 13 pass / 0 fail**（exit 0，约 1.3s）。
- 全量：`node --test tests/` → **959 tests / 958 pass / 1 skip / 0 fail**（exit 0，53928ms），与实施者自述数字一致；TypeScript/Node 无挂起，sidecar 与临时状态清理正常。
- 测试适配：`git diff` 确认 `tests/addressee.test.mjs` 仅同步默认值期望；`tests/barge-gate.test.mjs` 仅在期望对象补 `provider:'none', probeUrl:''`（无行为断言放宽）；`tests/config.test.mjs` 仅尾部新增 1 个 Stage 3 用例；`tests/index.js` 仅新增 1 行 import；`tests/speaker-bridge.test.mjs` 为新文件。

### 3.2 独立探针（自写，位于 `dsh-plugin/lysmor-companion/.out/rev-m7-3/`，均不改 `src`/`tests`）

- `probe-http.mjs`（隔离 `LYSMOR_COMPANION_DIR` + `makeFakeCtx` 真实 `apply` + 真实路由 handler + 真实 Node `http.createServer` fake sidecar + 真实 `fetch`）：**54/54 通过**。覆盖：
  - a 成功：`score:0.82`→`ownerScore:0.82`、`ownerScore:0.33`→0.33；sidecar 收到 `POST /verify`、`content-type: application/json`、`authorization: Bearer rev-secret-token`、body 恰为 `{audio,sampleRate:16000}`；响应不回显 token/audio；空 token 不发 `authorization` 头。
  - b 失败矩阵：上游 500、非 JSON、缺 score、score -0.1/1.1/字符串/null/1e999(Infinity)、`ok:false`、数组、`ownerScore:2`、空 body 全部 `200 {ok:false,code:'E_SPEAKER_UNAVAILABLE'}` 且每次真实请求上游一次；两者同时存在时优先 `score`（0.21 而非 0.91）；声明 `content-length:70000` 与 chunked 70KB 均 unavailable；302 重定向不跟随、目标 0 请求、Bearer 只发给配置源且响应无泄漏。
  - c 超时与资源：`serviceTimeoutMs=137` 永不响应 sidecar → 约 137ms 返回 `200 E_SPEAKER_UNAVAILABLE`，上游连接 aborted/closed；通过包装 `setTimeout/clearTimeout` 跟踪 137ms 定时器，超时与成功路径 `remaining=0` 无残留。
  - d 配置门控（provider none、serviceUrl 空/ftp/user:pass、speaker.enabled=false、addressee.enabled=false）：全部 200 unavailable、sidecar 请求数 0、fetchCalls 无 sidecar 请求。
  - e 会话/音频校验：未绑定 503 `E_NO_BIND`、缺失/空白/非字符串 session 400；缺失/非字符串 audio、非法 base64、非法长度/填充、非 WAV、RIFF 非 WAVE 400；chars>3,000,000 与 decoded>2,000,000 均 413；坏 JSON/数组 400；harness 超 4MB 413；GET 405；全部非法请求 sidecar 0 请求。
- `probe-real.mjs`（redaction + 真实 Node `http.createServer` 挂载捕获的 probe route handler）：**18/18 通过（含记录型 outcome）**。
  - `/voice/status`：`addressee.speaker` 精确字段 `{probeTimeoutMs:40, rejectThreshold:0.8, provider:'http', probeUrl:'/__lysmor-companion/voice/speaker/probe'}`，响应体无 `tok-rev-xyz`、无 `59999`、无 `serviceUrl`/`token` 字样。
  - `/config`：GET 非空 `serviceToken` 脱敏 `***`、meta/fishSync 不含真实 token；POST 回传 `***` 保留磁盘真实 token 且其他字段生效、响应不回显真实 token、磁盘无字面 `***`；POST 空串清空 token，GET 返回 `''`。
  - 真实 socket：正常小请求 200 ok ownerScore 0.55 且 sidecar 收到 Bearer；audio >3,000,000 chars 真实 socket 413 `E_AUDIO_TOO_LARGE`；`Content-Length >4MB` 4/4 为 `413 E_BODY_TOO_LARGE`；**chunked >4MB 4/4 为 `ECONNRESET`（S3-02 证据）**；超限请求后服务仍可正常响应，sidecar 请求数未增。
  - S3-05 证据：POST `serviceUrl:'http://user:pass@127.0.0.1:59999/verify'` 后 `fixes=[{key:'addressee.speaker.serviceUrl',from:'http://user:pass@127.0.0.1:59999/verify',to:''}]`，响应含 `user:pass`；磁盘与响应 config 正确归一为 `''`。
- `probe-client.mjs`（vm 切片客户端 pure helper + evidence helper + engine + startVad/resolveBargeGateStatus）：**24/24 通过**（含 5 项刻意验证 S3-01 绕过的 SEC 检查）。
  - g1：成功响应返回 `{ownerScore:0.77,wakeWord:false}`；POST 相对路径、body 仅 `{audio,session}`、WAV 16k RIFF/WAVE、带 signal；11 种失败/非法响应全部 `null` 不 throw；`https://evil`、`//evil`、`/\evil`、空串、`/` 均不 fetch；30ms 超时 ~预算返回 null 且 abort 调用；`'/\n/evil.example/x'` 等 4 种控制字符变体通过校验并调用 fetch，`new URL(..., base)` 解析为 `http://evil.example/x`（S3-01 证据）。
  - g2：window provider 优先（fetch=0、结果透传 wakeWord:true）；HTTP fallback 经 `addressee.speaker.probeUrl` 且 session 正确；fetch reject→ownerScore:null wakeWord:false；30ms 超时→null ~30ms；控制字符 probeUrl 在 collect 中同样被接受并调用 fetch（S3-01）。
  - g3：`startVad` 注入 `provider:'http'`/`probeUrl`/session；status reject 时 fail-closed `bargeGate.enabled=false`、`provider:'none'`、`probeUrl:''`；`resolveBargeGateStatus` 与 `startVad` 接受 `'/\n/evil.example/x'` 并传入引擎（S3-01）。
  - g4：barge gate HTTP other(0.1)→duck=1/suspend=0/commit=0、一次 POST 相对路径且 body.session 正确；owner(0.9)→suspend=1/commit=1/duck=1；unknown(fetch reject)→旧 suspend=1/commit=1；window provider 存在时 fetch=0。
- `probe-python.mjs`（系统 `py -3.11`，真实启动 `code/lab/voice/speaker_service.py --host 127.0.0.1 --port 0` 随机端口，结束后确认进程退出、端口拒绝连接）：**17 pass / 1 fail**；唯一失败为超限循环 `OVERSIZE content-length 6x outcomes=["ECONNRESET","ECONNRESET",413,"ECONNRESET",413,413]`，即 S3-03。其余通过：语法 `compile()` OK；顶层 import 全 stdlib；`GET /health` 200 `{ok:true,available:false,reason:"missing_dependency:librosa"}`；`POST /verify` 合法 WAV 200 `{ok:false,code:'E_SPEAKER_UNAVAILABLE',error:'missing_dependency:librosa'}`；GET `/verify` 404 JSON `E_NOT_FOUND`；坏 JSON/坏 base64/非 WAV/缺 audio 400 `E_BAD_REQUEST`；chunked 无 Content-Length 400 不挂起；`PUT /verify` 501 HTML（S3-08，仅记录不崩溃）；错误后 `/health` 仍 200；进程清理/端口关闭；`--host 0.0.0.0` 与 `--host ::` 均 argparse 拒绝（exit 2）。IPv6 等价通配解析 `::`/`::` 记录（S3-06）。
- `probe-python-fake.mjs`（临时目录复制脚本 + fake `speaker_lib.py` + 假模型/people.json/voices.npz，不写仓库；仅验证契约逻辑，不代表真实模型/准确率）：**11/11 通过**。覆盖：`available:true`；`/verify` 返回 owner 向量 cosine 最大值约 0.7071（role=friend 的 [1,0] 向量被忽略，证明 owner-only 过滤）；负 cosine 夹取为 0.0；embed 抛异常→200 `E_SPEAKER_UNAVAILABLE` 且不泄音频；成功/失败后临时 wav 在 400ms 内清理无残留（初始未等待时观察到响应返回瞬间 5 个临时文件仍被 finally 删除，属响应先写、finally 后删的短暂窗口，等待后 0 残留）；8 并发 `/verify` 全部 200 且成功后无临时文件残留；缺模型时 `/health` `available:false reason:"missing_model"`、`/verify` 优雅 unavailable。

### 3.3 负控（真实变异 → 跑测试 → 恢复 → sha256 核对）
| 组 | 变异（文件/位置） | 变异后测试结果 | 恢复与重跑 |
| --- | --- | --- | --- |
| NC1 | `src/index.js` L4501 `sp.provider === 'http'` → `false`（删除 provider http 生效分支） | `tests/speaker-bridge.test.mjs` **exit 1**；失败用例 a（成功代理）、b（上游失败矩阵）、c（超时/abort）等（`not ok 1 a`、`not ok 2 b`、`not ok 3 c`） | 恢复后 sha256 `0fc138f62e38ed17af987934f811e0f3f8b6222625accba5a543e17b9822d463` 与变异前一致；重跑 **13/13 pass**（exit 0） |
| NC2 | `src/index.js` L4532 score 校验去掉 `score < 0 \|\| score > 1` | **exit 1**；失败用例 b（score -0.1/1.1 越界被接受） | 恢复后 sha256 `0fc138f62e38ed17af987934f811e0f3f8b6222625accba5a543e17b9822d463` 一致；重跑 13/13 pass |
| NC3 | `src/index.js` L4487 `if (!isActiveSession(sid, store))` → `if (false)`（删除会话绑定校验） | **exit 1**；失败用例 e（未绑定 session 进入代理并返回 ownerScore 而非 503） | 恢复后 sha256 `0fc138f62e38ed17af987934f811e0f3f8b6222625accba5a543e17b9822d463` 一致；重跑 13/13 pass |
| NC4 | `src/client.js` L676 `if (!res || !res.ok) { finish(null); return }` → `finish({ownerScore:0.5,wakeWord:false})`（客户端失败不回落 null） | **exit 1**；失败用例 h1（非 2xx 等失败场景期望 null） | 恢复后 sha256 `ec6ab9604bf69576019fcea6e90ec9644cd67880e0dafb00b51e0f9266fbef59` 一致；重跑 13/13 pass |

负控结果原始记录：`.out/rev-m7-3/negative-controls.json`；变异日志：`.out/rev-m7-3/neg-NC*.log`。NC3 首次目标字符串在 index.js 出现 2 次（其他 voice 路由同名检查），已用含下一行 `const audio = body.audio` 的唯一上下文重新执行，最终 4 组均真红、恢复 sha 一致、重跑绿。

### 3.4 复核后文件 sha256（工作树恢复快照）
```
186d6d0a31183518426dfeeb9ab84894b4cdde78e3b53b98c5cbe936188dbb70  src/config.js
0fc138f62e38ed17af987934f811e0f3f8b6222625accba5a543e17b9822d463  src/index.js
ec6ab9604bf69576019fcea6e90ec9644cd67880e0dafb00b51e0f9266fbef59  src/client.js
6874c3459f7ee6200bc6a675321c967e750afb1369e1df8b40419623a4410961  src/turn/addressee.js
910fce7faa8c8eb110ddd487697498073dfa1cae6fa25fcee3ee5361d28860bc  tests/speaker-bridge.test.mjs
efec972d18edb84c7a4b7dc32c84fd78f147c3d766d176fb830bc2a643e545cd  code/lab/voice/speaker_service.py
```
`git status --short` 在负控前后一致：仅原 8 个已修改跟踪文件 + 未跟踪 `code/lab/voice/speaker_service.py`、`tests/speaker-bridge.test.mjs`（以及会话开始前已存在的无关 `data/`、`runtime/fish_runtime.bak-20261214-162918/`）；未提交、未改 `lib`。

## 4. 测试质量评估

优点：
- `speaker-bridge.test.mjs` 用真实 `apply(makeFakeCtx)` 注册路由并调用真实 handler；上游为真实 Node HTTP server + 全局真实 fetch（仅放行 loopback，其他 fetch reject 防意外外联）；sidecar 在 `finally` 中关闭并销毁 socket，全量套件 53.9s 正常退出无挂起。
- 覆盖面较完整：协议头/上游 body/Bearer、12 类坏上游响应、超时 abort、7 类配置门控零外发、会话/音频 19 类非法输入、token/audio 不泄漏、`/voice/status` 与 `/config` 脱敏、POST `***` 保留、客户端 VM 成功/失败/超时/非法 URL、window 优先级、startVad 注入与 fail-closed、barge HTTP other/owner/unknown/超时、静态标记。
- `config.test.mjs` 新增用例断言具体到 `fixes` 的 `key/from/to`、零修复路径、共享引用检查，断言强。
- 负控 4 组全部有效，变异后失败用例与预期一一对应，恢复 sha 一致。

不足/风险：
- 真实 socket 语义缺失：harness 的 fake req/res（`req.destroy` no-op）让 chunked 超限重置（S3-02）与真实连接关闭行为不可见；测试标题中的「真 HTTP」对插件路由不成立。
- 断言略松：`tests/speaker-bridge.test.mjs` L386-L387 与 L403-L405 允许 `[400,413]`，而设计口径为超限 413（当前实现 audio/char 超限确实 413；建议收紧以锁定契约）。
- 无自动化 Python 侧车测试；`tests/*.mjs` 无 `speaker_service` 引用，py_compile/缺依赖验证仅靠人工与本次独立探针，回归保护弱。
- 未覆盖 S3-01 控制字符变体、S3-04 流式响应上限、重定向（实现通过但无测试）、Python 超限 413 稳定性（S3-03）、IPv6 通配写法（S3-06）。
- 少量注释误导（L239-L240）不影响判定。

## 5. 未验证/残余风险声明

- 未运行真实 WeSpeaker 模型/onnxruntime/librosa，未测真实 EER/ROC、阈值校准、真实麦克风/外放 AEC、真实 TTS 打断；fake-deps 探针仅用假 encoder 验证脚本的 owner 过滤、score 计算/夹取、临时文件清理、并发与异常降级，不构成声纹效果验证。模型/权重许可由接入方核实（脚本 docstring 已声明）。
- `speaker_lib.SpeakerEncoder` 在 `_LOCK` 外被多线程共享调用（仅初始化加锁）；onnxruntime `InferenceSession.run` 通常线程安全、librosa/soundfile 为纯计算/独立读取，fake-deps 8 并发通过；真实模型下的并发稳定性未验证（低风险，供接入方留意）。
- 插件端点在客户端 abort/断开后不监听 `req` close 取消上游 fetch，上游请求会继续到 `serviceTimeoutMs`（最长 5000ms，finally 清理）；不会永久泄漏但高频超时/中止可能短时占用上游连接（Low 观察）。
- `lib/` 尚未重建（流程上由 lead 在 pass 后重建并核对 src↔lib 41/41）；合入前必须重建，否则运行时仍加载旧 `lib/index.js`（无 Stage 3 端点/字段）。
- 未修改 `src/`、`tests/` 或其他文档；唯一写入的仓库交付物为本报告 `docs/review/2026-12-18-m7-stage3-review.md`。

## 6. 复审建议

优先修复 S3-01（High）、S3-02、S3-03、S3-04（Medium）并补齐对应回归测试（真实 socket chunked 413、Python 超限循环 413、控制字符 probeUrl 拒绝、上游 chunked/无 content-length 流式上限）；S3-05/S3-06 同步修复成本低，建议一并处理；S3-08 可按需。修复后由 lead 重建 lib 并重新提交 Stage 3 复审（重点复跑负控 NC1-NC4 与新增边界用例）。
