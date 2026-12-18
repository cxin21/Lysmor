/** 「node --test tests/」这个契约命令的入口文件。
 *
 * 背景（实测）：Node v22.22.2 的 --test 参数被当作文件/glob，直接把目录传进去会被 CJS loader
 * 当成模块目录解析（Error: Cannot find module '...\tests'），一个用例都不会跑。
 * 目录下存在 index.js 时 Node 会把它当入口载入 —— 于是这里逐个 import 真实用例文件，
 * 让契约命令 node --test tests/ 仍然覆盖全部用例（而不是让验收命令永远红）。
 *
 * 覆盖范围（2026-12-17 实测，别写成「等价」）：node --test tests/ = 270 例（269 pass / 1 skip，
 * 含 replay/ 下 24 例）；node --test tests/*.test.mjs = 246 例（只覆盖顶层文件，不含 replay/）。
 * 差 = 子目录 replay/ 的 24 例（glob 不递归子目录）；两边都会随新增用例变动，以当次实测为准。
 */
import './section.test.mjs'
import './tabs-contract.test.mjs'
import './workbench.test.mjs'
import './config.test.mjs'
import './p0.test.mjs'
// 2026-12-17：P0-3 cue 模型（结构化 cue → DSH 会话生成正文；legacy 计数）
import './cue.test.mjs'
// 2026-12-17：P0-9 单脑白名单契约（llm.stream 唯一、followup 唯一、鱼脑不再生成正文）
import './single-brain.test.mjs'
// 2026-12-17：M0-1 打点（环形 50/最近秩/meta 防文本泄漏/measure 不掩盖异常）
import './metrics.test.mjs'
// 2026-12-17：M0-2 统一事件信封（§3.1/§3.7；seq/id、环形 50、replayFrom 续传、payload 拒正文、SSE 线格式）
import './events.test.mjs'
// 2026-12-17：M0-2 SSE 出口工厂（405/头/续传/重同步/上限/背压/清理/心跳）
import './events-sse.test.mjs'
// 2026-12-17：记忆渲染时间归一 + 三层硬限（≤5 条 / ≤600 字符）
import './timefmt.test.mjs'
// 2026-12-17：打断后下一轮一次性告知「只念到 X 秒」（对齐 OpenAI Realtime truncate 语义）
import './interrupt-note.test.mjs'
import './barge.test.mjs'
import './bridge.test.mjs'
import './recall-alias.test.mjs'
import './media.test.mjs'
// 2026-12-15：运行时作用域回归（真调 apply/路由/投递闭包，防 ReferenceError 假绿）
import './runtime-apply.test.mjs'
// 2026-12-16：E-18 /studio 其余视图运行时回归（persona drift、node/未知 view、system 端口聚合）
import './studio-views.test.mjs'
// 2026-12-16：E-13 push since 语义 + 轮询首轮游标只读 last（独立文件：config.js 路径按进程固化）
import './e13-push.test.mjs'
// 2026-12-16：语音面（MiMo TTS/ASR）纯函数与配置回归
import './voice.test.mjs'
// 2026-12-16：语音路由 + 自动朗读运行时回归（真 apply + stub 上游）
import './voice-runtime.test.mjs'
// 2026-12-16：P1 流式朗读（assistant-stream 逐句入队、message 去重兜底、队列 seq 游标）
import './voice-split.test.mjs'
import './voice-stream.test.mjs'
// 2026-12-16：P1/P2 客户端接线（enqueue/seq 游标、免提 VAD、三态、提交重试）源码级回归
import './voice-client.test.mjs'
// 2026-12-16：语音/视频会话互斥（全局租约、409、TTL 过期）
import './voice-mutex.test.mjs'
// 2026-12-16：Live2D 静态资源路由（模型/运行时可取、越界与缺失如实拒绝）
import './live2d-assets.test.mjs'
// 2026-12-16：LLM 控制 Live2D 动作（动作表/归一/队列纯函数 + 客户端动作表同步）
import './live2d.test.mjs'
// 2026-12-16：Live2D 动作路由与 lysmor_live2d 工具运行时回归（真 apply）
import './live2d-runtime.test.mjs'
// 2026-12-17：M0-3 离线回放基线（§0.2 多帧切帧与口径、§0.5 尺子 1；不依赖真实 ~/.dsh）
import './replay/replay.test.mjs'
// 2026-12-17：M1-1 插话闸门规则层标注集（§5.3 六路由/规则顺序/L1·L2·L3；rules 纯函数不接线）
import './turn-gate.test.mjs'
import './admission.test.mjs'
// 2026-12-17：M1-3 接线（say 编排 + /voice/say 路由 + 中止写回/滞留补唤醒 + 客户端切换）
import './say-wiring.test.mjs'
// 2026-12-17：M0-3 baseline 命令行契约（skipped exit 0 / --manifest 封样与 sha256 校验 exit 2）
import './replay/baseline-cli.test.mjs'
import './splitter.test.mjs'
import './turn-vis.test.mjs' // 2026-12-17：M2-1 可见性判定纯函数（§5.2 三级 final/commentary/tool + 已播即算）
// 2026-12-17：M2-3 进度投影（§5.5/§3.2/§3.5/§3.7；纯投影器 + 真接线 SSE work/state/progress + /turn/state 轮询兜底）
import './progress.test.mjs'
import './speech-wiring.test.mjs' // 2026-12-17：M2-4 服务端朗读接线（vis/splitter/played/配置）
import './playback-client.test.mjs' // 2026-12-17：M2-5 客户端播放并发/呼叫条/轮询兜底/已播回报
import './context-assembler.test.mjs' // 2026-12-17：M3-3 上下文分层预算与装配（纯逻辑 + 依赖注入）
import './context-wiring.test.mjs' // 2026-12-17：M4-1 W 线上下文装配器接线（预取/L1 去重/compaction/诚实降级/回滚）
import './classifier.test.mjs' // 2026-12-17：M3-1 闸门模型分类层（纯模块 + 依赖注入；规则→模型→默认 work/L1）
import './talk-lane.test.mjs'
import './m3-wiring.test.mjs' // 2026-12-17：M3-4 接线（分类器/T 线/上下文/nudge）
import './protocol-held.test.mjs' // 2026-12-17：M4-3 协议握手 protocolVersion/held + outbox 四类错误 + 三处时间表示（S-30/S-31）
import './presence.test.mjs' // 2026-12-17：M4-4a 形象与表情（presence 纯模块 + live2d priority 默认 2 + moodface 钩子/静态回退；§5.9、S-32/S-33）
import './config-v4.test.mjs' // 2026-12-17：M4-5 配置 schema v4（默认字段/migrateConfig/备份迁移/损坏回退；§3.9、§7.3）
import './m4-frontend.test.mjs' // 2026-12-17：M4-5 前端接线（client priority 拒绝记录/健康卡片/通话线提示 + 视频页 core 钩子适配；§5.9/§5.10/§5.11、S-17/S-32/S-34/S-35）
// 2026-12-17：M4-4b 健康自检四态 + 统一路由守卫/限流/config 脱敏（§5.11/§5.12、S-36..S-39）
import './sys-health.test.mjs'
import './auth-guard.test.mjs'
import './m5-asr.test.mjs' // 2026-12-17：M5 第一阶段（语音端点/两级断句/ASR 协议/采集纯模块；§5.1、S-01/S-02）
import './m5-wiring.test.mjs' // 2026-12-17：M5 第二阶段接线（/voice/asr JSON/预算/requestId + /voice/status asr 配置 + 客户端 AudioWorklet 采集/回退）
import './interjection-order.test.mjs' // 2026-12-18：M6-1 X3/S-15 连续两句 300ms 内的排序与同轮语义去重
import './addressee.test.mjs' // 2026-12-18 addressee 融合/规则/模型回退（WP-A）
import './voiceprint.test.mjs' // 2026-12-18 voiceprint 纯逻辑（WP-A）
import './addressee-wiring.test.mjs' // 2026-12-18 addressee 接线：/voice/say/say.js/客户端证据（WP-B）
import './barge-gate.test.mjs' // 2026-12-18 M7 Stage 1：播放态 barge 说话人门（旁聊不打断，owner/unknown 旧行为）
import './speak-cap.test.mjs' // 2026-12-18 M7 Stage 2：H-4 长回复朗读上限（voice.speakMaxChars 默认 800；流式/轮末共享预算，写回不截断）
import './speaker-bridge.test.mjs' // 2026-12-18 M7 Stage 3：本地声纹 provider 桥（HTTP 侧车契约 + 客户端 probe 回退 + barge gate HTTP provider）
import './speaker-service-python.test.mjs' // 2026-12-18 M7 Stage 3：Python 侧车自动化（缺依赖降级 / 413 稳定 / host 校验 / 405 JSON）
import './startvad-singleflight.test.mjs' // 2026-12-18 closure M-1：startVad 单飞与 pending 取消（防双麦克风/stream/AudioContext 泄漏）
// 2026-12-19：实时视觉/长期记忆/情绪 Live2D/自定义音色流式降级 + 通话控制双角色流式朗读
import './vision.test.mjs'
import './memory-longterm.test.mjs'
import './live2d-emotion.test.mjs'
import './voice-custom.test.mjs'
import './social-call-voice.test.mjs'
// 2026-12-19 审计补齐：以下 14 个升级测试文件此前未被入口 import，CI 实际从未执行。
import './call-speech.test.mjs'
import './branch-protocol.test.mjs'
import './call-control.test.mjs'
import './call-branches.test.mjs'
import './call-speech-wiring.test.mjs'
import './social-wiring.test.mjs'
import './call-tools.test.mjs'
import './social-talk-persona.test.mjs'
import './social-persona-section.test.mjs'
import './social-snapshot.test.mjs'
import './voice-diarize.test.mjs'
import './call-branch-wiring.test.mjs'
import './call-hardening.test.mjs'
import './call-hub.test.mjs'
