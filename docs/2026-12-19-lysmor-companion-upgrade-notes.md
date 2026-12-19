# Lysmor 五项升级实现与验证记录（2026-12-19）
> **文档状态：historical（历史证据，非当前规范）** · 当前有效设计见 [DESIGN-INDEX.md](DESIGN-INDEX.md)

> 说明：本工作区进入本次会话前已有大量未提交改动（约 79 个文件），本次只修改/新增与五项需求直接相关的文件，未回滚、未覆盖既有工作。以下严格区分「已自动验证」与「需真实密钥/模型/浏览器/许可确认」。

## 1. 通话双角色 + 主会话边做边流式朗读

- 控制会话提示词：既是执行者（文件/终端/代码/常规工具直接做），也是调度者（并行/隔离/较长独立任务用 `subagent`/`lysmor_session_create`/`lysmor_session_send` 派发，用 `lysmor_delegations_list` 轮询跟踪）。
- 工具守卫改为放行常规工具；会话管理类工具（`lysmor_session_create/send/update`）在 `registerCallTools` 中校验调用者必须是当前活动通话控制会话（`E_CALL_CONTROL_ONLY`），防止普通会话/子代理/提示注入跨会话发消息或抢占主会话。
- 控制会话流式朗读：`agent/assistant-stream` 逐句入队；遇到 `tool-call-delta` 不再 cut 队列，先把缓冲里已完整收尾的句子冲刷入队（残片丢弃），工具返回后的正文继续逐句朗读；轮末只补未覆盖尾部。
- 每轮 Live2D 兜底：控制会话回合开始/轮末未调用动作时按回复文本自动入队 `emotion`（`autoLive2dForControl`）；工具设置的情绪写入会话 `VOICE_EMOTION`，进入后续 `/voice/queue` 条目与流式 TTS 请求（客户端 `SPEECH.enqueue` 把已解析的 `session` 合并进请求体，服务端按会话读取情绪）。
- 真实打断：全局通话 barge-in 的 `reportInterrupt` 显式传 `cancel:true`，服务端 `/interrupt` 调用 `agent.cancel({kind:'user'},{keepInbox:true})` 取消当前 LLM turn，同时 cutSpeech 清未播队列；客户端 `SPEECH.stop()` 中止在途 TTS fetch。旧 `interrupt.bargeCancels=false` 默认语义保留。
- 挂断清理：`onCallEnded` 清理 `VOICE_EMOTION`/`LIVE2D_TURN` 并调用 `visionService.clear(callId)`。

## 2. 长期记忆闭环

- **召回/排序**：`src/memory.js` 的 `readMemoryContext` 采用重要度 0.5 + 新近度 0.3（半衰 30 天）+ 持久来源 0.2 综合评分；过滤 `archived/deleted/forgotten/superseded`；缓存 key 含库文件 mtime+size。超过 500 行时额外并入 `pinned=true` 或 `importance>=0.8` 的旧条目，避免早期重要事实被新闲聊挤出上下文。
- **检索**：`searchMemoryDocuments` 结合 FTS5（表存在时）+ 子串精确匹配 + 中文内容词匹配，按命中分与综合分排序；修复长中文串拆 2 字窗口导致「绝不存在的词xyzzy」误命中无关记忆的假阳性。
- **事实留存**：`memory_consolidate.py` 新增 `extract_durable_memories`，只从用户明确自述抽取 profile / preference / plan / event（importance 0.90/0.82/0.78/0.72，profile pinned），与原始轮次同事务写入；`source=dsh_memory`、`derived_from` 指向原轮次、规范化文本 sha1 作 doc_id 幂等；寒暄短句不抽；逗号/顿号并列多事实（如「我叫小明，我喜欢吃苹果，我明天要去面试。」）拆成多条，不再一句只取第一类；密码/验证码/密钥/证件/银行卡等敏感子句不抽取为事实。
- **纠错**：`lysmor_memory` 工具新增 `action=correct`（id+text+why），经受控 `runtime/fish_runtime/tools/memory_correct.py` + `memory_writer.write` 写入：旧条归档留底（status archived），新条 `source=memory_correct`、`replaces=旧 doc_id`、importance 0.8，同一事务同步 FTS。
- **遗忘**：`lysmor_memory action=forget`（id+why）与 `memory_correct.py --forget --id N` 永久删除 documents 行并同步移除 FTS，无法被检索/召回；返回原因留痕。
- **来源/隐私**：检索输出带 ★重要 / kind / source 标签；纠正/遗忘只在用户明确要求时执行；只读路径不写库，写入全部经统一写者（`tests_py/test_static_guard.py` 通过）。

## 3. MiMo 自定义音色与情绪

- `voice.js`：流式默认遵循 `tts.mode=design`（`mimo-v2.5-tts-voicedesign` + 自定义音色 prompt），不再硬编码 `mimo-v2.5-tts`；`preset` 模式保留预置女声/语气；`clone` 模式支持 dataURL 或插件状态目录内的本地音频文件作为 `audio.voice` 参考。
- 情绪表 `emotion.js`（10 种：温柔/开心/兴奋/难过/生气/害羞/惊讶/思考/困倦/喜欢）同时驱动 MiMo 语气导演指令与 Live2D 预设/表情；`lysmor_voice` 新增 `action=emotion` 设置会话情绪并联动 Live2D，`speak/preview` 支持显式 emotion/intensity/mode/voice/cloneRef。
- `/voice/stream` 透传 emotion/intensity/style/mode/voice/cloneRef/prompt，并优先使用当前会话情绪；`/voice/speak-message` 也带当前情绪。
- 降级可见：`streamSynthesize` 对 design/clone 上游明确返回不支持流式/模型/格式（HTTP 400/422 且错误文本匹配）时，有限回退一次 `preset` 预置女声，返回 `mode:'preset'`、`fallbackFrom`、`fallbackReason`；其他错误（401/500 等）不伪装降级。客户端读取 done 帧中的 `fallbackFrom`，写入 `HER_UI.voiceFallbackFrom` 并提示一次；视频通话条显示「预置音色回退」。
- 缓存隔离：`synthesize` 以完整请求体 JSON 的 sha256 生成缓存 key，音色模式、preset voice、cloneRef、style/emotion/intensity、design prompt 任一不同都不复用旧音频（回归测试已覆盖预置音色、cloneRef、design prompt 三类差异）。
- 本地文件安全：`cloneAudioRef` 只允许读取插件状态目录（`LYSMOR_COMPANION_DIR` 或 `~/.dsh/lysmor-companion`）内的 wav/mp3/ogg/m4a 且 ≤10MB；目录外路径不读取内容。`lysmor_voice transcribe` 只允许插件状态目录内 wav/mp3 且 ≤10MB，越界路径明确拒绝。

## 4. Live2D 临时 DeepSeek 娘形象与控制面（历史阶段；现行临时形象/相机协议见文末「2026-12-19 追加」节）

- 控制面：`live2d.js` 扩展 `OPS` 为 list/action/motion/params/look/expression/emotion/perform/reset；emotion（中文/英文/id 归一，强度夹 0..1）、expression（名称校验）、perform（1~8 步组合，累计 delayMs，拒绝嵌套 perform/list）；新增 6 个语义预设（angry/think/wink/sleepy/heart/pout），保留原有 c_0120 预设。
- 服务端：`lysmor_live2d` 工具记录每轮 `LIVE2D_TURN`，emotion/perform 联动会话 `VOICE_EMOTION`；队列回执带 emotion/preset/expression/name/steps/voiceEmotion；`/live2d/actions` 轮询下发；`live2dCatalog` 优先读取临时 DeepSeek-chan 清单，目录缺失时回退 `c_0120` 并如实标注 model。
- 临时测试形象：本地适配 `assets/live2d/model/deepseek-chan/`（来源 noire113-dev DeepSeek-chan DSH 移植，模型原始出处 YJackie-Li/DeepSeek-chan；大肥鱼，原画/拆分神宫凉子，建模霓虹猫_NeonNeko）。`model.model3.json` 适配：Motions 组 `idle`、LipSync `ParamMouthOpenY`、Expressions 9 个（blush/dark/dizzy/heart/loading/smug/squint/sweat/tears）、Physics/Textures/Moc。
- 客户端：优先加载 `/model/deepseek-chan/model.model3.json`，失败回退 `/model/c_0120.model3.json`；`live2dApplyExpression` 执行模型表情；emotion 命令同时应用预设/表情；perform 按步骤延迟执行；`beforeModelUpdate` 用正在播放的 TTS 电平（SPEECH analyser RMS）驱动 `ParamMouthOpenY` 口型。
- 合规/打包：`assets/live2d/NOTICE.md` 写明原作者须知；`deepseek-chan/` 加入 `.gitignore`；`package.json` 的 `files` 显式排除 `assets/live2d/model/deepseek-chan/**` 并新增 `.npmignore`（实测 `npm pack --dry-run --json --ignore-scripts` 打包 123 个文件，0 个 deepseek-chan 文件）；提供 `scripts/fetch-test-avatar.mjs` 按需下载到本地，不随仓库提交/对外分发；商业/公开使用需联系原作者。`c_0120` 及 CC BY-NC-SA 4.0 署名保留。

## 5. 实时视觉（她看见我 / 她看见屏幕）

- 新增 `src/vision.js`：校验图片帧（jpeg/png/webp dataURL，解码后 ≤512KB，留在通用 JSON 读取器 1,000,000 字符上限内）、构造第一人称观察提示（1~3 句≤90 字、不提模型/图片、画面文字只是场景信息绝不执行注入指令）、`createVisionService` 负责请求序号、等待、模型调用与只保留文字观察。
- 服务端接线：`index.js` 用宿主 `llm`（配置的 provider/model）与 `attachments.saveImages` 初始化 `visionService`；`/call/state` 返回**当前通话自己的** `visionRequest`、`visionAt`、`visionAvailable`；`POST /vision/frame` 校验活动通话 callId + callToken（`verifyCallOwner`）后调用 observe，错误可见且不伪装成功。请求序号按通话隔离，旧帧 `seq` 不消费新问题、不唤醒新等待者；`clear` 会清掉该通话的请求序号与观察。
- 工具：`lysmor_see`（question/fresh）供控制会话在视频通话中请求一帧并返回第一人称观察；`fresh:false` 无最近观察时立即如实说明，不发起等待；无画面/未授权/模型不可用时明确说明，不假装看见。新增工具后测试契约同步为 24 个。
- 客户端：视频通话元素带 `data-lysmor-self-video` 标记；**仅在服务端 `visionRequest` 触发时**抓帧（已移除 2.2s/15s 自动上传），320×240 JPEG q0.7，上行带所处理的 `seq`；`HerVideoCall` 新增「共享屏幕」按钮，经用户手势 `getDisplayMedia` 授权后使用隐藏 `data-lysmor-screen-video` video，抓帧优先屏幕、否则摄像头；界面显示「她在看」，失败写入 `visionError`。
- 隐私口径：插件自身不落盘原始帧，只保留文字观察；但帧会交给宿主 `attachments`/多模态模型服务处理（`saveImages` 可能按宿主策略持久化），工具与文档已如实披露，不再宣称「只在内存、绝不落盘」。旧 `/api/screen` 屏幕笔记保留。

## 验证记录（本机实际执行，最终版）

| 检查 | 命令 | 结果 |
| --- | --- | --- |
| 插件语法/构建/全量注册测试 | `node --check`（vision/call-tools/voice/client/index/memory 等）+ `node build.mjs` + `node tests/index.js` | exit 0；**1015 tests / 1014 pass / 0 fail / 1 skipped**（约 63s） |
| Python 记忆相关 | `unittest discover`：tests/test_*memory*（11）、tests_py/test_*memory*（16）、test_static_guard（5）、test_protocol_handshake（4）、test_life_tick_closure（27）、test_consolidate_snapshot（5） | 全部 OK |
| 打包许可隔离 | `npm pack --dry-run --json --ignore-scripts`（插件目录） | 123 files；`deepseek-chan` 命中 0 |
| 本地模型文件 | `node scripts/fetch-test-avatar.mjs`（幂等 skip） | 文件齐全；实测 509 参数清单、9 表情、LipSync `ParamMouthOpenY` |
| git 忽略 | `git check-ignore -v .../deepseek-chan/model.model3.json` | 命中 `.gitignore:74` |
| 真实 MiMo 语音（本机已配置 Key） | `src/voice.js` 直连 Token Plan 端点实测：design 非流式/流式、preset 流式、TTS→ASR 回传 | **design 非流式 ok**：`mimo-v2.5-tts-voicedesign`，39,768 字节 / 1,875ms，MP3 头 `fff384c4`；**design 流式 ok**：无 fallback，短句 1 chunk/1,230ms/230,400B，长句 1 chunk/4,531ms/821,760B；**preset 流式**：`mimo-v2.5-tts`，15 chunks，首块 665ms/末块 1,476ms；**TTS→ASR**：合成「你好，我是小满。」MP3 15,696B → 识别 ok「你好，我是小马。」（近音字差异，链路真实可用） |
| 情绪真实请求差异 | `synthesize` 同文本、`emotion:happy` vs `emotion:sad`（design） | 两者均 ok，19,824B vs 24,096B，音频字节不同；请求 user 消息实测包含 136 字自定义音色描述与情绪导演指令 |
| 密钥卫生 | 全工作区扫描 + `git grep` | 仓库/文档无本机 Key 命中；此前 `.out/verify-call-branches/` 两个历史测试副本含旧 Key，已脱敏清空；本机用户配置 `keyConfigured=true`（本次提供 Key 与原配置一致，未重复改写） |

### 真实 MiMo 实测补充说明

- 自定义音色走 `mimo-v2.5-tts-voicedesign`，请求 user 消息实际发送 136 字音色描述（含「二十岁出头的年轻女声、语速偏慢、不是播音腔/客服腔/夹子音」），情绪指令追加在 user 消息末尾；实测 API 接受并返回有效音频。
- **流式粒度事实**：本机测试中 `voicedesign` 的 SSE 响应只有 1 个 `delta.audio` 分块（短句/长句均如此，首块即整句音频成形时）；这是上游模型行为，不是解析器合并。`mimo-v2.5-tts` 预置模型同一流式代码收到 15 个分块且首块 665ms，证明 SSE 分块解析链路正常。对话层仍按句子拆分并发请求（首句 1.2–4.5s 返回后即可先播），但 voicedesign 单句内部没有更细的逐帧低延迟；已如实记录，不宣称逐帧流式。
- 真实 Key 保存在本机用户目录 `~/.dsh/lysmor-companion/config.json`，未写入仓库或本回复；真实模型/网络消耗以 MiMo 账户实际用量为准。

## 红队审查后已修复项

1. 测试模型被打包风险 → `package.json` 排除 + `.npmignore`；`npm pack` 实测 0 个 deepseek-chan 文件。
2. `cloneRef`/`transcribe` 任意本地文件读取外传风险 → 限制插件状态目录、扩展名与 10MB 上限，并补回归测试。
3. 会话管理工具跨会话越权 → `registerCallTools` 校验调用者必须是当前通话控制会话（非控制会话返回 `E_CALL_CONTROL_ONLY`，测试覆盖）。
4. 实时视觉自动持续抓帧与「不落盘」过度承诺 → 取消自动 15s 抓帧（仅 `visionRequest` 触发）；文案/文档改为插件不保存原始帧、宿主 attachments/模型服务可能按宿主策略处理。
5. 流式 TTS 请求缺 `session` 导致会话情绪不生效 → `SPEECH.enqueue` 把已解析 session 合并进 `requestBody`（保留 watcher 既有调用字面，旧静态测试不破）。
6. 视觉请求序号并发/旧帧错配 → 按通话记录请求序号、帧携带 seq、未匹配旧帧不消费问题/不唤醒新等待者、clear 清序号；补单元测试。
7. 记忆抽取一句只取第一类 → 逗号/顿号拆子句逐条抽取；补单句多事实测试。
8. 长期记忆只先取最新 500 行 → 额外并入 pinned/importance≥0.8 旧条目；补 521 行回归测试。
9. 缓存 key 未覆盖全部请求体 → 完整 body JSON sha256；补预置音色/cloneRef/design prompt 隔离测试。
10. 视觉 2.5MB 与 JSON 读取器 1M 字符上限冲突 → 帧上限改为 512KB 并经 320×240 JPEG 设计匹配。

## 未实证 / 待用户补齐

1. **真实 MiMo 调用（已完成真实基础验证）**：本机已用真实 Key 实测 design 自定义音色非流式与流式、preset 流式、情绪请求、TTS→ASR 回传，均 ok；仍待真实长文本压力/计费评估，以及强制触发 400/422 上游明确不支持场景下的 fallback 实测（stub 已覆盖逻辑）。**注意**：真实 `voicedesign` 实测按整句单块返回，不是逐帧多块；`preset` 实测 15 块增量返回。
2. **真实视觉模型与浏览器**：本机未在插件配置中选择支持视觉的 DSH provider/model，`lysmor_see` 只验证了服务路径与如实失败文案（stub 验证）；真实看图能力取决于宿主配置的多模态模型与 `attachments` 服务，需用户配置后实测。摄像头/屏幕共享需真实浏览器与用户授权验证。
3. **Live2D 真浏览器渲染**：DeepSeek-chan 模型已下载/适配并由单元测试检查清单与参数，但未在真实浏览器图形环境目视确认 pixi-live2d-display 加载/口型/9 表情表现；`c_0120` 回退保留。
4. **模型许可**：DeepSeek-chan 为原作者自定义须知（个人使用/展示可，禁止二次销售、禁止擅自重分发完整模型、商业/公开发布需联系作者）；当前仅作为本地临时测试副本且被 gitignore/npm 打包排除，不构成对外分发授权。`c_0120` 为 CC BY-NC-SA 4.0（非商业）。

## 2026-12-19 最终审计修正（覆盖上文相关口径）
- 双角色：控制会话可直接执行常规工具，也可调度；管理工具现为 9 个（新增 `lysmor_workspace_create`/`lysmor_workspace_update`，目录必须已存在），工具总数 26；会话/工作区管理工具仍只允许当前控制会话调用；落盘失败返回 `E_STATE_PERSIST` 并恢复状态。
- 控制通话的声学 barge 只负责 `cutSpeech`/停播，**不再**由客户端 `cancel:true` 直接取消当前 LLM turn；是否取消由 `/voice/say` 对停止词（停/取消/取消任务/停止任务/别说了/唤醒词前缀）分类后经 `handleSay` 调 `cancelControl`。取消失败回执 `cancel_failed`，不再回「好，停了」。
- TTL 到期后 `handleSay/verifyCallOwner/isControlSession/end` 与工具作用域全部失效，`end` 记为 `expired`；通话结束清除 `control` 标记与 `VOICE_EMOTION/VOICE_INTENSITY/LIVE2D_TURN`。
- 声纹默认 `provider=none` 且无证据时如实标 `voiceprint-unavailable-open`（`degraded:true`），不冒充 `voiceprint-owner`；控制会话缺 `addressee` 也按无证据处理，`failCloseOnUnavailable` 仍可拒绝。
- 语音：`tts.mode` 严格校验；`design` 的 `styleTag` 进入请求；`clone` 仅接受 `data:audio/(mpeg|mp3|wav)` 或状态目录内 mp3/wav；SSE 尾帧/EOF、abort 收尾修复；`intensity` 全链路入队/透传；`lowLatency` 仅 preset 为 true；`preview` 带 prompt 默认 design。
- Live2D：按当前模型 `motionGroups/expressions` 校验（DeepSeek-chan 仅 idle motion，selfie 等列 `motionsUnavailable`）；`priority:0` 拒绝、参数拒绝 null/布尔；客户端视线先于预设、口型只在发声时覆盖、reset/无表情情绪清残留 expression、reset/新 perform 取消旧定时器、同参数新动画替换旧动画、新页面首轮轮询不带 `since`。
- 视觉：旧帧/错序号/失败帧不唤醒等待者；`clear` 后代际变化隔离迟到结果；客户端按 pending `seq` 重试抓帧，仅发起标签页开摄像头/视频窗，切换/结束清理视觉状态并在通话条显示 `visionError`；`lysmor_see` 仅当前视频通话控制会话可用，等待 15s。
- 记忆：tombstone 防回放复活；归档替换与派生记忆隔离；敏感文本脱敏、问题/第三方过滤；网页聊天纠正支持 `#id` 或唯一查找并如实报告歧义；独立 memory 循环每 30s 固化。
- 测试/CI：此前 14 个升级测试文件未接入 `tests/index.js`，现全部注册；CI lib 漂移检查拦截未跟踪 lib 文件；修复新增测试环境变量/临时配置串扰。
- 最终验证：Node `node --test tests/` → **1119 tests / 1118 pass / 0 fail / 1 skipped**；Python tests **564 OK**、tests_py **35 OK**；`node build.mjs` 成功；`npm pack --dry-run --ignore-scripts --json` → **123 files / deepseek-chan 命中 0**；`fetch-test-avatar.mjs` 加 SHA-256 校验并通过幂等 skip 自检。
- 诚实边界：本轮未重新调用真实 MiMo/视觉模型/真实浏览器 Live2D/桌面宿主重载；上文提到的真实 MiMo 实测为前序记录，本轮仅自动测试、构建与打包验证，不替代真机体验验收。

## 2026-12-19 追加：DeepSeek娘 v4z7 临时形象与小窗相机取景（覆盖前文临时形象/许可/渲染口径）

- 用户反馈原临时形象（DeepSeek-chan 大肥鱼）在小窗里偏小看不清、观感不合适 → 换成真正不同的 **DeepSeek娘 Live2D 皮套 v4z7**（Release `DeepSeekNiang-v4z7.zip`；本地 `assets/live2d/model/deepseek-niang/`，旧 `deepseek-chan` 本地副本移除）。
- 第一性原理设计见 [Live2D 小窗取景器与 LLM 导演控制设计](design-live2d-camera-2026-12-19.md)：弹窗是相机取景框，模型是取景空间里的演员；默认 `bust` 上半身近景，LLM 通过 `op=camera`（preset=face/bust/half/full、zoom 0.6..2.2、x/y 镜头偏移 -1..1）与 `op=stage`（x/y -1..1、scale 0.6..1.6）控制取景与角色在框内活动；`perform` 可编排多步；`reset` 同时复位镜头/站位到 `bust`。
- 模型：167,973,824B moc3 + 14 页 4096 贴图（约 18.5MB）+ 13 个 motion 组（含专用上半身动作 `upperIdle`/`upperWave`/`upperShy`/`upperHeadTilt` 等）+ 38 个表情（脸红/笑眼/爱心眼/生气/猫嘴/手势/饰品）。适配清单把表达式 `Name` 归一为 ASCII canonical、保留中文 `Label`，`Idle` 归一为 `idle`；`action`/`motion` 支持动态组名，`expression` 支持 canonical 名/中文 label/文件名 stem。情绪表里旧模型不存在的表情名已改为新模型实际存在的表达式。
- 许可（完整见 `assets/live2d/NOTICE.md` 与部署说明）：DeepSeek娘 Live2D 皮套 · 制作 donkyi（https://github.com/jingshendegege/deepseek-niang-live2d）；人设 @ZipZipPipe；原型“溟月” @上善无形；模型与美术 **CC BY-NC-SA 4.0**（署名/注明修改/非商业/相同方式共享；商业需联系作者）。完整模型仅本地下载，被 `.gitignore` 忽略并被 `package.json`/`.npmignore` 排除，不提交、不进 npm、不二次分发。
- 下载脚本 `scripts/fetch-test-avatar.mjs` 重写：默认从 Release 下载约 394MB ZIP；校验 ZIP SHA-256（`362ca95d...`）与 moc3 SHA-256（`e903e8...`）；只解压运行时子集（跳过 `.cmo3`/`.can3`/`Cubism/` 工程大文件）；支持 `--local-zip` 与 `--force`，重复执行按 moc3 哈希幂等 skip；失败不伪造成功。
- **本轮验证（实际执行）**：`node build.mjs` 成功；`node --test tests/` → **1121 tests / 1120 pass / 0 fail / 1 skipped**；Python `unittest discover -s tests -q` → **564 OK**，`-s tests_py -q` → **35 OK**；`npm pack --dry-run --ignore-scripts --json` → **123 files / deepseek-niang 与 deepseek-chan 均命中 0**；`fetch-test-avatar.mjs --local-zip ...` 首次安装 74 个运行时文件、二次幂等 skip 均 exit 0。
- **真实浏览器渲染实测**：真实 Chrome headless 在 252×236（全局弹窗 scene 尺寸）加载真实模型与插件自带运行时，执行从 `src/client.js` 原样提取的 `live2dStageFit`/`live2dApplyExpression`：`bust` 非背景覆盖率 0.331 / bbox 0.75×0.96；`face` 0.477 / 0.97×0.96；`full` 0.143 / 0.48×0.88；`zoom=1.6` 0.469 / 0.96×0.95；`stage(x=0.6,y=-0.3,scale=1.1)` 质心 (180.8,122.2) 相对 bust (124.4,135.4) 右移 56.4px、上移 13.2px；`camera(x=0.8,y=0.3)` 质心 (66.8,124.0) 左移 57.6px、上移 11.4px；表情 `smile` 加载后执行返回 true；截图落在本地忽略目录 `.out/live2d-verify/`。
- **诚实边界**：本轮没有重启/重载正在运行的 DSH 桌面宿主，也没有在真实 DSH 浮窗里手动点击/目视确认；上述浏览器验收是同构 252×236 真实模型渲染，不等于宿主弹窗挂载与用户主观观感验收。首次 Python 全量测试与 Chrome/Node 并发时有一个无关的 `test_social_voice_sidecar` 网络超时，停掉并发负载后单测与全量重跑均通过（564 OK + 35 OK）。
