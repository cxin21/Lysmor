# 04 · 视角 host：插件宿主扩展契约 / 版本门禁 / 多通道一致性（外部对照）
> **文档状态：research（调研，非当前规范/非必做需求）** · 主题归口见 [DESIGN-INDEX.md](../../DESIGN-INDEX.md)

- 调研日期：2026-12-17（本机时区 Asia/Shanghai）
- 视角：DSH 插件集成 —— 宿主扩展契约、能力声明与版本门禁、失败隔离与降级、权限与密钥、多通道一致性、分发
- 抓取方式（真实联网）：`raw.githubusercontent.com` 原始文件、`api.github.com` 仓库树/目录列表、`modelcontextprotocol.io` 规范页正文
- 核实级别：`源码` = 我读了原始文件并引用其标识符或行号；`README` = 只读了仓库 README；`摘要` = 只有检索摘要。本文件没有把任何「仅摘要」的内容写成结论。
- 已覆盖清单规避：下面 5 个仓库全部不在已覆盖清单内，无重查项。

---

## 1. modelcontextprotocol/modelcontextprotocol —— 版本协商是硬约束，能力是开集

- **①repo**：https://github.com/modelcontextprotocol/modelcontextprotocol
- **②核心机制（证据：源码 + 官方规范页）**
  - `schema/2025-11-25/schema.ts` 第 12 行：`export const LATEST_PROTOCOL_VERSION = "2025-11-25";`。仓库 `schema/` 目录（GitHub contents API，2026-12-17 实测）有 6 个版本目录 + `draft`：`2024-11-05`、`2025-03-26`、`2025-06-18`、`2025-11-25`、`2026-07-28`、`draft`。规范页顶部对旧版本显示「You are viewing an older version」。
  - 能力是开集：`ClientCapabilities`（同文件第 310 行）内 `experimental?: { [key: string]: object }`（第 314 行）允许任意非标准能力；`listChanged?: boolean`（第 322 行）挂到具体能力项下；`tasks?: {...}`（第 346 行）。`ServerCapabilities` 同构（第 386 行起，`tasks` 在第 433 行）。
  - 协商是 MUST 级：`initialize` 请求里客户端 MUST 发它支持的一个 `protocolVersion`；服务端支持则 MUST 回同一版本，否则 MUST 回它支持的另一个版本；客户端不支持则 SHOULD 断开。HTTP 传输下后续请求 MUST 带 `MCP-Protocol-Version` 头。
  - 安全口径：工具即任意代码执行；工具描述中的 annotations 视为不可信，除非来自可信服务端。
  - 证据类型：schema.ts 与版本目录列表为 `源码`；lifecycle / tools 页文字为官方规范页正文（`源码`级，但非仓库文件）。
- **③可借鉴点**：在插件↔鱼脑这道进程边界上加一个 `protocolVersion`，落点是 `dsh-plugin/lysmor-companion/src/bridge.js` 的探测结果（当前只返回可达性/端口）。插件侧持有 `SUPPORTED_BRAIN_PROTOCOLS = ["1"]`，鱼脑 `/api/health` 回 `{protocolVersion:"1"}`；不匹配时把该面标 `degraded: version-mismatch` 并只读，而不是继续打请求。`lysmor_capabilities` 的返回值从三态灯扩为「按面 `{state, protocolVersion, reason}`」。
- **④不可照搬的原因**：MCP 是跨进程、跨厂商、两端可独立升级的线协议，所以必须付 session 初始化 + 能力交集 + 版本头三件套。Lysmor 的插件与鱼脑同一个 repo、同一台机器、同一份发布出厂，两端同版本概率极高，完整协商接近纯开销；而且 MCP 从 2024-11 到 2026-07 已出 6 个版本目录，这个节奏单人项目跟不起。
- **⑤对 Lysmor 的启示**：版本门禁要放在「进程边界」，不要放在「包依赖」。证据：`dsh-plugin/lysmor-companion/package.json` 只有 `peerDependencies: {"@deepseek-ai/cordis": "~4.1.0", ...}`，我 grep 整个插件目录（`--include=*.json/*.md/*.js`）没有任何 `engines` 字段——npm 在运行时不会因为 peerDependencies 不满足而拒绝加载。

## 2. langgenius/dify-plugin-daemon —— manifest 里写死「我要什么」，加载前先求交集

- **①repo**：https://github.com/langgenius/dify-plugin-daemon
- **②核心机制（证据：源码）**
  - `pkg/entities/plugin_entities/plugin_declaration.go` 第 27 行 `type PluginPermissionRequirement struct`，字段 `Tool/Model/Node/Endpoint/App/Storage`（第 28–33 行），每个都是指针且带 `validate:"omitempty"`；配套方法 `AllowInvokeTool()`（第 36–37 行）等 8 个 allow 判定。`PluginResourceRequirement`（第 115 行）里 `Memory int64` 注释 `// Memory in bytes` 且 `validate:"required"`（第 117 行），`Permission *PluginPermissionRequirement`（第 119 行）。
  - 实际 manifest（`internal/core/local_runtime/testdata/plugin-with-both/manifest.yaml`）：`resource:` 下 `memory: 1048576`（1 MiB）+ `permission: tool: enabled: true`；`meta.runner:` 下 `language: python`、`version: "3.12"`、`entrypoint: main`。
  - 隔离在进程级：`internal/core/local_runtime/subprocess.go` 第 21 行 `getInstanceCmd()`，第 30 行 `exec.Command(pythonPath, "-m", r.Config.Meta.Runner.Entrypoint)`；第 104 行 `cmd.StdinPipe()`、第 109 行 `cmd.StdoutPipe()`，插件通过 stdin/stdout 与 daemon 通信（README 亦确认：local runtime 以子进程启动、走 STDIN/STDOUT；另有 debug（TCP 全双工）与 serverless 两种 runtime）。
  - 分发有签名：`cmd/commandline/signature/verify.go` 的 `Verify(difypkgPath, publicKeyPath)`——未给公钥时走 `decoder.VerifyPlugin(...)` 用官方内置公钥；给了公钥走 `decoder.VerifyPluginWithPublicKeys(...)`，算法为 RSA。
- **③可借鉴点**：把「她需要什么」写成布尔权限块，在**加载时**求交集，缺什么就少注册什么工具，而不是调用时 400/500。落点：`src/credentials.js` 目前是「`ctx.credentials` ref 优先 → env fallback」；把 fallback 提升为显式声明，例如在插件清单里写 `permissions: {fishBrain:{http:true}, credentials:{read:["FISH_API_TOKEN"]}, data:{write:["data/"]}}`，加载器据此决定是否注册 voice/push 工具。
- **④不可照搬的原因**：Dify 付子进程 + 内存限额 + RSA 签名 + 三套 runtime 的代价，是因为它面向多租户与第三方市场、要跑不可信代码。Lysmor 是单机单用户、插件与鱼脑同仓同作者，拆子进程只会把同一个 `data/` 变成两个写者（SQLite WAL + outbox JSONL 的游标推进都在假设单写者）。签名机制更没有落点：没有 registry 侧，也没有第二个签名者。
- **⑤对 Lysmor 的启示**：学「声明式权限 + 加载时拒绝」，不学「沙箱执行」。因为 Lysmor 的信任边界不在代码，而在 `data/`（记忆与人格同处一目录，一损俱损）。

## 3. n8n-io/n8n —— 发布前扫描的三态结论，与「没跑的检查」是一等公民

- **①repo**：https://github.com/n8n-io/n8n
- **②核心机制（证据：源码）**
  - `packages/@n8n/scan-community-package/src/scanner.ts`：`export const CHECKS = { PROVENANCE: "provenance", SOURCE_REPOSITORY: "source", ESLINT: "eslint" }`；`EXIT_CODES = { SCAN_SUCCEEDED: 0, INTERNAL_ERROR: 1, SCAN_FAILED: 2 }`，并用 `incomplete?: boolean` 区分「没查完」与「查了不过」；`skippedChecks` 的注释原文语义是「没有运行的检查，所以 pass 不覆盖它们」；ESLint 的 warnings 有明确注释「They never fail a scan」。
  - 结论形状：`PackageScan`/`JsonReport` 带 `status: passed | failed | error`、`check`、`findings[]`（含 file/line/column/rule/origin: source|package）、`warnings[]`、`skippedChecks[]`、`source{owner,repo,gitCommit}`。
  - 本地扫描与线上扫描共用同一套规则：README 说明本地扫描的文件清单取自 `npm pack --dry-run`，因此尊重 `files` 字段与 `.npmignore`；provenance 与 attested-source 两项在本地扫描被跳过并列入 `skippedChecks`。
  - 规则侧独立成包：`packages/@n8n/eslint-plugin-community-nodes`（如 `@n8n/community-nodes/require-homepage`、`node-usable-as-tool`，含 `recommended` 配置与 `docs/rules/*` 的 UX 约定）。仓库内同时有 `packages/@n8n/permissions`、`packages/@n8n/extension-sdk` 目录（仅确认存在，内容未读）。
- **③可借鉴点**：把 `preflight.py` / `probe.mjs` 的输出改成三态结构化：`{status, check, findings[], warnings[], skippedChecks[]}`，`status=error` 退 1、`status=failed` 退 2，CI 与用户提示分开。最值钱的是 `skippedChecks`：Lysmor 现在「能力探测失败按 feature 关面」，但关掉的面没有任何结构化记录，等于静默降级。
- **④不可照搬的原因**：provenance/attestation 依赖 npm registry + Sigstore + CI OIDC 身份链；Lysmor 是本地 zip / 手动放进 `dsh-plugin/` 的安装方式，没有 registry 侧，attestation 没有验证者。n8n 的 ESLint 规则集也绑定了它自己的 Node 描述符结构（resource/operation/authentication），Lysmor 的工具是 `ctx.tool(...)` 注册的 MCP 风格，规则没有复用面。
- **⑤对 Lysmor 的启示**：把「没跑到的检查」当一等公民输出。等价到人话：能力探测失败必须写进 snapshot 与面板，而不是只把面板变灰——用户需要能区分「她坏了」与「她没启动」。

## 4. AstrBotDevs/AstrBot —— 版本区间 + 拓扑加载序 + 环内节点不拖垮环外

- **①repo**：https://github.com/AstrBotDevs/AstrBot
- **②核心机制（证据：源码，`astrbot/core/star/star_manager.py`，全文 116KB）**
  - 版本门禁真的会拒绝加载：第 1000 行 `_validate_astrbot_version_specifier`，用 `packaging.specifiers.SpecifierSet` 解析 PEP 440 区间，第 1026 行 `if not specifier.contains(current_version, prereleases=True):` 返回 `AstrBot {VERSION} does not satisfy plugin astrbot_version: {spec}`。
  - 插件间依赖用 `author/name` 双段 ID + 版本区间：第 738 行 `dependencies: dict[str, SpecifierSet]`；第 742 行强制 `dependency.split("/")` 必须两段；第 761 行 `SpecifierSet(specifier)`；重复依赖直接抛 `PluginDependencyError`。
  - 加载顺序是拓扑序：第 18 行 `from graphlib import CycleError, TopologicalSorter`；第 379 行 `order = TopologicalSorter[str]()`；第 410–411 行按 `manifest.dependencies` 建边；第 413–417 行 `order.prepare()` 捕获 `CycleError` 后注释「Nodes independent of a cycle can still be initialized」——环里的节点不拖垮环外节点。
  - 依赖安装失败是 fail-closed：第 559 行 `except DependencyConflictError` 记日志后 `raise`；第 641 行 `async with pip_installer.install_import_guard():`，安装期和导入期都有守卫。
  - 每个插件有作用域：`plugin_scope(plugin_id)` 上下文管理器（第 1660、1800、1887 行等多处），配套 `_purge_modules`（第 1068 行）从 `sys.modules` 清掉该插件相关模块以支持重载。
- **③可借鉴点**：把「面」当成依赖节点做拓扑启动。Lysmor 现在 `index.js` 是顺序 `register`，任意一处 throw 影响全插件；改成 `faces: { bridge:">=0.3", voice:">=0.3,<0.4" }` 的声明 + 拓扑序，环内（例如 voice↔live2d 共享同一个 websocket）只跳过环内节点，其余照常注册。
- **④不可照搬的原因**：AstrBot 的热重载靠 Python `sys.modules` 清理 + 进程内 pip 安装（`pip_installer`），Node/DSH 插件没有等价的模块清除语义，已加载的 client bundle（`dsh.client.immediately: true`）也无法原地替换。在 Windows 单机、CPU-only、成本敏感的前提下往用户机器上跑 pip 会凭空多出一个「装依赖失败」的故障面。
- **⑤对 Lysmor 的启示**：学「环内不阻塞环外」，不学「运行时装依赖」。判断标准：一个面的初始化失败，是否只应该影响它自己依赖链上的下游。

## 5. nonebot/nonebot2 —— 多通道支持是声明 + 静默裁剪

- **①repo**：https://github.com/nonebot/nonebot2
- **②核心机制（证据：源码）**
  - 加载走 import hook：`nonebot/plugin/manager.py` 第 14 行 `from importlib.abc import MetaPathFinder`；第 209 行 `class PluginFinder(MetaPathFinder)`；第 210 行 `find_spec`；第 217 行委托 `PathFinder.find_spec(fullname, path, target)`；第 249 行 `_new_plugin(...)` 登记，第 258 行 `_revert_plugin(plugin)` 回退。
  - 插件元信息里显式声明通道支持：`nonebot/plugin/model.py` 的 `PluginMetadata` 数据类，字段含 `name`、`description`、`usage`、`type`、`homepage`、`config: Type[BaseModel] | None`、`supported_adapters: set[str] | None`、`extra`。`supported_adapters` 注释写明格式 `<module>[:<Adapter>]`、`~` 是 `nonebot.adapters.` 缩写、`None` 表示支持所有适配器。
  - 解析失败是静默跳过：`get_supported_adapters()` 用 `contextlib.suppress(ModuleNotFoundError, AttributeError)` 逐个解析，未安装的适配器直接不进集合——加载期裁剪，而不是调用期报错。
- **③可借鉴点**：给每个工具/面板加 `supportedChannels: ["web"] | null`（`null` = 全部），在注册期求交集，未装通道就不注册。Lysmor 现在 `dsh.client.platform: "web"` 只描述了客户端产物，没有任何「这个工具只能在某个通道用」的声明；未来接 Telegram/侧栏之外的通道时，这层声明能避免在调用期判断。
- **④不可照搬的原因**：NoneBot 的插件粒度是「一个 Python 模块 = 一个插件」，靠 import hook 拿模块名做生命周期；DSH 插件是 cordis 服务，生命周期由 `ctx.plugin()` 与 effect scope 管，client 部分在编译期打包成单独 bundle。照搬 import hook 会与 cordis 的 dispose 语义冲突（谁负责撤销已注册的 tool）。
- **⑤对 Lysmor 的启示**：通道支持写成「声明 + 静默裁剪」，绝不在调用期判断通道。这条与现有单脑契约同向：通道是出口，不是大脑。

---

## 跨项目结论（可被反驳的判断）

1. **插件隔离强度应该跟「代码来源的不可信度」成正比，而不是跟项目规模成正比。** 证据：Dify 面向第三方市场才付子进程 + RSA 签名 + 内存限额；n8n 的社区节点在宿主进程内运行，只做发布前静态扫描（`CHECKS` 三项）与 provenance。反驳条件：如果 n8n 出现过被社区节点攻破的实例，这条就不成立。
2. **在运行时被强制的版本门禁只有 Python 生态做到了，Node 生态的 `engines`/`peerDependencies` 基本只是文档。** 证据：AstrBot 第 1026 行真的用 `SpecifierSet.contains` 拒绝加载；Dify 用 `validate:"required"` 的 manifest 字段拒绝；而 Lysmor 插件只有 `peerDependencies: @deepseek-ai/cordis ~4.1.0`，全目录无 `engines` 字段。反驳条件：如果 DSH 宿主自己校验 peerDependencies 并在不满足时拒绝激活插件。
3. **「关面」如果不留下结构化记录，等于静默失败；把「没跑的检查」写进输出比把「跑过的检查」写漂亮更重要。** 证据：n8n 的 `skippedChecks` 与 `incomplete`、AstrBot 的 `_build_failed_plugin_record`；对照 Lysmor 的 `probeServices` 失败只保留 error 字符串。反驳条件：如果 Lysmor 的 snapshot 已经把每个面的失败原因单独落盘。
4. **多通道一致性靠「声明 + 注册期裁剪」，不靠「调用期分支」；同一份大脑在不同通道上的差异应该只体现在出站能力，不体现在生成逻辑。** 证据：NoneBot `supported_adapters` + `contextlib.suppress` 静默裁剪、AstrBot 的 platform adapter 注册表；两家的对话生成逻辑都不随通道变化。反驳条件：若某个通道的输入模态（语音）真的需要不同的思考路径，则这条不成立——但那属于「输入适配」，仍不是生成逻辑分支。

## 可能击穿 Lysmor 的失败模式

1. **「插件与鱼脑永远同版本」会挂。** 一旦鱼脑对 `livingmemory.db` 做 schema 迁移，而插件仍按旧列读，`recall` 返回 0 条会被当成「她忘了」，而不是「读失败」——记忆丢失与记忆为空在 UI 上长得一样。需要 schema 版本字段 + 读失败显式与「空结果」区分。
2. **「能力探测失败 = 该面关掉」会挂。** `src/resilience.js` 的 `withBudget` 有毫秒预算（`probeFishLlmProxy` 默认 800ms），鱼脑在 CPU-only 冷启动时可能超过预算，插件会把所有面判死并写进 snapshot：用户看到「她坏了」，实际是「她在启动」。需要把「超时」与「拒绝连接」分成两种状态，并对启动期做退避重试。
3. **「配置写失败会显式报错」会挂。** `src/config.js` 的 `loadConfig()` 在 strict 读失败时回落到 DEFAULTS 并保留 `configFault()`，`normalizeConfig()` 还会把越界值「纠正」并返回 `fixes`。如果面板只显示 normalize 后的值、不显示 `fixes` 与 fault，用户改的端口被悄悄改成默认值，等于配置被静默改写。
4. **「`data/` 只有一个写者」会挂。** outbox 的 JSONL 游标推进与 `turn_id` 幂等键依赖进程内序。任何往 Dify 式子进程或 AstrBot 式热重载方向的演进，都会让 `livingmemory.db`（WAL）与 outbox 变成双写者，第一条被破坏的就是「先写后发、成功才推进游标」。
5. **「插件崩溃不影响宿主」是未核实假设。** DSH 插件在宿主进程内，`import` 期 throw 与探针类工具的失败路径未必被宿主 catch（我未读 DSH 宿主的插件 factory 异常处理，标 `未核实`）；而 `dsh.client.immediately: true` 让 client 侧在启动即执行。在没有证据前，顶层注册必须逐面 try/catch，不能假设宿主兜底。

## 附录：未核实 / 抓取失败

- **koishijs/koishi**：`raw.githubusercontent.com` 与 `cdn.jsdelivr.net` 两条路径均返回 `read ECONNRESET`（同一时段其他仓库 raw 正常），未拿到源码，因此**不采用**、不写入结论。若后续要用，它的价值点在 cordis 的 effect scope dispose 语义。
- **n8n `packages/@n8n/permissions`、`packages/@n8n/extension-sdk`**：只从目录列表确认存在，内容未读，故不作任何机制断言。
- **MCP `schema/2026-07-28`**：只确认目录存在，未读其内容；文中所有 MCP 字段与行号均来自 `schema/2025-11-25/schema.ts`。
- **DSH 宿主的插件 factory 异常处理**：未读，第 5 条失败模式已标 `未核实`。
