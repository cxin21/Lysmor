# 通话中「她在对谁说话、是否需要回应」调研（2026-12-18）
> **文档状态：research（调研，非当前规范/非必做需求）** · 主题归口见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)

> 委托方：Agent lead；执行：res-speaker。范围：仅写本报告文件，不改代码、不提交 git。调研问题：说话人分离、声纹验证、唤醒词/关键词检测、多人对话的 addressee detection、TS-VAD 与 AEC/双讲，以及无唤醒词条件下对 Lysmor 的融合判断。
> 证据口径：访问日期均为 2026-12-18；「已开」= 本次实际用 web_fetch 打开了原始页面/RAW 文件；「仅摘要」= 只看到搜索引擎摘要或页面未载全文，「未核实」= 本次没有拿到原始证据。所有性能数字均为来源各自数据集上的报告，不等于 Lysmor 场景指标。

## 0. 一页结论

1. **成熟可借鉴的是零件，不是端到端「读心」**：浏览器 AudioWorklet 取流、本地 VAD/ONNX 小模型、本地唤醒词、已注册声纹的可信度打分、回放状态门控都成熟；pyannote/NeMo/3D-Speaker 的离线说话人分离适合做后处理或高配 Python 侧车，不适合直接塞进每次 1–2 秒的实时判定。
2. **「对谁说话」只能概率融合，不能靠单信号**：声纹回答「像不像阿澈」，VAD 回答「有没有人声」，回声门控回答「是不是她在播」，addressee 研究回答「这句话像不像对系统说」；语义与对话连续性补充。研究文献的共同点是声学、文本、解码器、对话状态互补，单信号都会误报。
3. **误报比漏报更贵**：无唤醒词自动接话时，把旁人/视频/她自己 TTS 残响当成阿澈，会抢话、泄露上下文、浪费 LLM/TTS；漏报只表现为「她没理我」，用户可重说。因此无人声/非明确场景应 precision-first，明确唤醒词/按钮/push-to-talk 才高召回。
4. **浏览器端最大未知数是「本地 TTS 是否被 browser AEC 当回声参考」**：规范只规定约束语义，不保证 local WebAudio/TTS 播放被消除，也不暴露残余回声分数或纯参考信号；Lysmor 当前 `echoCancellation:true` 是否足够，必须做实验，不能靠想象。
5. **推荐第一阶段不做全量在线 diarization**：用「回放门控 + 本地 VAD + 本地唤醒词/按钮 + 声纹匹配（侧车已有 ONNX 资产）+ 简短 follow-up 窗口 + ASR 文本线索」；在线 diarization、TS-VAD/Personal VAD 作为实验项；只在采集到多说话片段后异步跑离线分离/聚类。

成熟度快照：

| 类别 | 成熟可借鉴 | 研究原型或闭源不确定 | 对本需求不适用/需回避 |
|---|---|---|---|
| 说话人分离 | 离线 pyannote community-1、NeMo Sortformer 离线/流式配置、3D-Speaker/WeSpeaker 离线 diarization | pyannoteAI live 服务细节未核实；NeMo 流式真实延迟未实测 | Simple Diarizer（GPLv3、离线聚类）；1 秒级在线全量 diarization |
| 声纹验证 | SpeechBrain ECAPA、Resemblyzer、pyannote embedding、WeSpeaker/3D-Speaker 模型 | 1–3 秒 EER 无可搬迁的统一数值；TS-VAD/Personal VAD | 把声纹当安全认证；用默认阈值直接上生产 |
| 唤醒词 | openWakeWord（本地、ONNX/TFLite）、Porcupine（本地、浏览器 SDK，需 AccessKey） | Porcupine 商业条款未核实；Snowboy 已停止官方维护 | Snowboy 做新依赖；always-on 云端上传 |
| Addressee | 声学风格/文本/ASR 特征融合论文；AMI 语料/标注 | 真实智能音箱内部 side-conversation 分类器未公开；gaze 依赖摄像头/校准 | 单靠文本角色规则；桌面无摄像头却照搬 gaze |

## 1. 说话人分离（diarization）

### 1.1 能力、形态与许可对照

| 项目/模型 | 开源许可（已核实部分） | 离线/实时 | 关键能力与限制 |
|---|---|---|---|
| pyannote.audio `community-1` | 库 MIT；模型 CC-BY-4.0、gated | 开源卡片是整段文件离线 pipeline；未给流式接口 | 16k mono；本地跑、可离线；CPU 默认、可选 GPU；支持指定/上下界说话人数；输出 exclusive 版本便于对齐转录 |
| pyannote `speaker-diarization-3.1` | HF API 标 MIT、gated | 未核实其卡片的实时说明 | 被 community-1 卡片称为 legacy，整体 DER 多处更高（作者报告） |
| 3D-Speaker | 代码 Apache-2.0；模型权重各自许可未核实 | 离线脚本/实验形态 | 单/多模态声纹、识别、diarization；CAM++/ERes2Net 等；预训练在 ModelScope |
| WeSpeaker | 代码 Apache-2.0；模型随训练数据集许可（VoxCeleb 示例为 CC-BY-4.0） | 离线 embedding/diarization；ONNX runtime 模型 | 同时做 embedding/相似度/聚类 diarization；LM 模型文档称对 >3s 长音频更好 |
| NVIDIA NeMo | 仓库 Apache-2.0；具体 checkpoint 许可未核实 | 文档明确有 offline 与 online Sortformer | Sortformer 端到端；另有 VAD+embedding+MSDD 级联；流式配置示例上限 4 说话人、chunk_len 188 帧 |
| Simple Diarizer | GPLv3 | 离线（整段 wav -> segments） | Silero VAD + SpeechBrain x-vector/ECAPA + 聚类；默认 1.5s 窗、0.75s 步长、默认 2 人；重叠不同说话人按中点切开而非标重 |

**最小音频时长**：没有统一标准。pyannote community-1 卡片未写最小输入；Simple Diarizer 默认用 1.5s 窗；WeSpeaker 文档提示 LM 模型更适合长音频（如 >3s）；pyannote embedding 示例用 3s 滑窗；Resemblyzer 的声纹注册建议 5–30s。因此「1 秒内稳定分人」没有来源支持，必须用 1/2/3 秒切片自测。

**典型错误模式**：说话人数估错、短轮次被吞、重叠语音把标签打乱、远场/噪混/同性别相似导致聚类错、把背景电视音聚成新说话人。pyannote community-1 的公开 DER（不做 forgiveness collar、计入重叠）在 AMI IHM 为 17.0%、AMI SDM 19.9%、CALLHOME 26.7%、AVA-AVD 44.6%、Ego4D 46.8%——说明自由环境仍远非零错误，桌面外放/会议背景不能假设「开了就准」。

### 1.2 来源与核实

| 来源（标题/发布方） | URL | 访问与核实 | 关键结论摘录 |
|---|---|---|---|
| pyannote/speaker-diarization-community-1（Hugging Face / pyannoteAI） | https://huggingface.co/pyannote/speaker-diarization-community-1 | 2026-12-18；已开（resolve README + HF API） | 模型卡：`license: cc-by-4.0`、gated；输入 mono 16k，立体声自动混单声道、其他采样率自动重采样；`pipeline(... ) # run the pipeline locally`；可离线、CPU 默认；DER 对比 3.1：AMI IHM 17.0 vs 18.8，AliMeeting 20.3 vs 24.5；支持 num_speakers/min_speakers/max_speakers |
| pyannote/speaker-diarization-3.1 API metadata（Hugging Face） | https://huggingface.co/api/models/pyannote/speaker-diarization-3.1 | 2026-12-18；已开 API JSON；模型卡页面超时，卡片正文未核实 | `license: mit`、`gated: auto`、lastModified 2024-05-10；标签含 speaker-diarization/overlapped-speech-detection；具体模型卡性能与实时说明未核实 |
| pyannote-audio README 与 LICENSE（pyannoteAI/CNRS） | https://raw.githubusercontent.com/pyannote/pyannote-audio/main/README.md ；https://raw.githubusercontent.com/pyannote/pyannote-audio/main/LICENSE | 2026-12-18；已开 | 库许可证 MIT；community-1 是开源 pipeline，precision-2 是付费/托管的 pyannoteAI 服务；community-1 示例把整段 `audio.wav` 送入 pipeline |
| Powerset multi-class cross entropy loss for neural speaker diarization（Plaquet & Bredin，INTERSPEECH 2023） | https://arxiv.org/abs/2310.13025 | 2026-12-18；已开摘要 | 将 multi-label 改为 powerset 多类，用专用类表示重叠说话人；摘要称在 9 个基准上主要提升重叠语音与域偏移稳健性，并消除阈值超参。 |
| pyannoteAI Diarization 功能页（pyannoteAI） | https://docs.pyannote.ai/features/diarization | 2026-12-18；仅搜索摘要，未核实 | 搜索摘要称可处理预录文件与 live audio、可调说话人数；这是厂商托管服务页，不代表开源的 community-1 有实时流接口。 |
| 3D-Speaker README 与 LICENSE（ModelScope/达摩院） | https://raw.githubusercontent.com/modelscope/3D-Speaker/main/README.md ；https://raw.githubusercontent.com/modelscope/3D-Speaker/main/LICENSE | 2026-12-18；已开 | 代码 Apache-2.0；支持 single/multi-modal SV、speaker recognition、diarization，预训练模型在 ModelScope；README 报告 VoxCeleb1-O EER：CAM++ 0.65%、ERes2Net-large 0.52%（各自基准，非本场景）；DER：AISHELL-4 10.30、AliMeeting 19.73、AMI_SDM 21.76 |
| 3D-Speaker: A Large-Scale Multi-Device, Multi-Distance, and Multi-Dialect Corpus（arXiv:2306.15354） | https://arxiv.org/abs/2306.15354 | 2026-12-18；已开摘要 | 语料含 >10,000 说话人，每人被多设备、不同距离同时录制，部分多方言；用于解耦设备/距离/方言等不相关因素，说明跨设备/远场确为研究重点。 |
| WeSpeaker README 与 LICENSE（wenet-e2e） | https://raw.githubusercontent.com/wenet-e2e/wespeaker/master/README.md ；https://raw.githubusercontent.com/wenet-e2e/wespeaker/master/LICENSE | 2026-12-18；已开 | 代码 Apache-2.0；定位 speaker embedding learning，支持 embedding/similarity/diarization；可 CPU/CUDA/MPS；`online feature extraction` 指特征提取，不等同于流式 diarization。 |
| WeSpeaker Pretrained Models 文档（wenet-e2e） | https://raw.githubusercontent.com/wenet-e2e/wespeaker/master/docs/pretrained.md | 2026-12-18；已开 | 预训练模型分 `.pt` 与 ONNX runtime `.onnx`；模型许可随数据集（VoxCeleb 示例为 CC BY 4.0）；带 `_LM` 的模型经大 margin 微调，文档称对长音频（如 >3s）表现更好。 |
| WeSpeaker Python Package 文档（wenet-e2e） | https://raw.githubusercontent.com/wenet-e2e/wespeaker/master/docs/python_package.md | 2026-12-18；已开 | 支持 `extract_embedding`、`compute_similarity`、`diarize`、`register`/`recognize`；默认 16k 重采样、VAD 默认开启；device 可 cpu/cuda/mps。 |
| NeMo Speaker Diarization Models 文档（NVIDIA） | https://docs.nvidia.com/nemo-framework/user-guide/latest/nemotoolkit/asr/speaker_diarization/models.html | 2026-12-18；已开 | NeMo 支持两类：端到端 Sortformer（有 offline 和 online 版本，online 设长 chunk 也可做离线）；级联 clustering + MSDD（MarbleNet VAD、TitaNet embedding、MSDD）。 |
| NeMo Speaker Diarization Configs 文档（NVIDIA） | https://docs.nvidia.com/nemo/speech/latest/asr/speaker_diarization/configs.html | 2026-12-18；已开 | Sortformer 示例 `max_num_of_spks: 4`；streaming 配置 `streaming_mode: True`、`spkcache_len: 188`、`chunk_len: 188`、`window_stride: 0.01`（10ms/帧，188 帧约 1.88s，换算值）；说明流式是固定说话人数上限、分块状态缓存设计。 |
| NVIDIA NeMo LICENSE（NVIDIA） | https://raw.githubusercontent.com/NVIDIA/NeMo/main/LICENSE | 2026-12-18；已开 | Apache License 2.0 文本；具体模型/checkpoint 的额外条款本次未逐个核实。 |
| simple_diarizer README、源码与 LICENSE（cvqluu） | https://raw.githubusercontent.com/cvqluu/simple_diarizer/main/README.md ；https://raw.githubusercontent.com/cvqluu/simple_diarizer/main/simple_diarizer/diarizer.py ；https://raw.githubusercontent.com/cvqluu/simple_diarizer/main/LICENSE | 2026-12-18；已开 | README 是几条代码的简化 pipeline；源码 `Diarizer(window=1.5, period=0.75)`、默认 `num_speakers=2`、`silence_tolerance=0.2`，用 Silero VAD + SpeechBrain xvec/ecapa，重叠不同标签按中点截断；LICENSE 为 GPLv3，闭源分发/嵌入需评估 copyleft 义务。 |

## 2. 声纹验证（speaker verification / voiceprint）

### 2.1 注册、打分、阈值与指标

- **Enrollment**：注册通常是把 1 段或多段注册音频送进 speaker encoder，得到 embedding 并保存；验证时把新音频 embedding 与注册 embedding 比余弦相似度/距离。WeSpeaker 文档直接提供 `model.register('spk1', 'spk1_audio1.wav')` 和 `model.recognize(...)`；SpeechBrain 用 `SpeakerRecognition.from_hparams(source="speechbrain/spkrec-ecapa-voxceleb")`，`verify_batch` 返回 score 与 same/different 判定；pyannote embedding 用 `Inference(model, window="whole")` 提向量再算 cosine。
- **指标概念（通用定义，非某来源数字）**：FAR = 冒认者被接受的比例；FRR = 本人被拒绝的比例；EER = 调阈值使 FAR=FRR 时的错误率。EER 只是单一工作点，不能代替实际部署目标；应按「误把旁人/电视当阿澈」和「阿澈被拒」的代价选阈值，并分别报告 FAR/FRR。
- **阈值不能照搬**：SpeechBrain 文档的 `verify_batch` 默认 `threshold=0.25`（cosine distance），这是该实现/模型的默认值，不是跨麦克风、跨语言、跨距离的通用阈值。必须用现场设备、麦克风增益、外放/耳机、正常/小声/情绪化语音重新标定。
- **短语音 1–3s**：没有找到可直接套用的统一最小长度。Resemblyzer README 明说 voice profile 从「a few seconds of speech (5s - 30s)」建立；WeSpeaker 文档称 `_LM` 模型对 >3s 长音频更好；pyannote embedding 滑窗示例为 3.0s/步长 1.0s；Simple Diarizer 的 embedding 窗是 1.5s。工程结论：<1.5s 只能作低置信线索，1–3s 必须实测并做多段聚合，不能把 5 秒以上的 EER 数值外推到 1 秒。
- **跨设备/噪声/情绪**：3D-Speaker 语料明确覆盖多设备、多距离、多方言；Resemblyzer README 自述「robust to noise」但「works best on English language only」；这些都是来源自述/数据设计，不等于中文桌面外放场景达标。情绪（喊叫、笑、哭、压低声音）、感冒/耳麦、AGC/降噪/AEC 处理会改变声道和嵌入分布；本次未拿到针对 Lysmor 的可核查量化数据，标**未核实**，列为必测域偏移。
- **反欺骗**：ASVspoof 5 摘要说明攻击包括 spoofing、deepfake、对抗攻击，且「Attacks significantly compromise the baseline systems」；Resemblyzer README 的 fake speech detection 演示自述只是「modest detection」。结论：声纹是**便利性/说话人归属线索**，不能单独做账户/敏感操作认证；注册模板与音频要本地保存并征得同意。

### 2.2 来源与核实

| 来源（标题/发布方） | URL | 访问与核实 | 关键结论摘录 |
|---|---|---|---|
| speechbrain/spkrec-ecapa-voxceleb API metadata（Hugging Face / SpeechBrain） | https://huggingface.co/api/models/speechbrain/spkrec-ecapa-voxceleb | 2026-12-18；已开 JSON；模型卡 README 超时未核实 | `license: apache-2.0`、数据集 VoxCeleb、模型标签 ECAPA/TDNN，接口 `SpeakerRecognition`、`gated: false`；具体 EER 未从模型卡核实。 |
| speechbrain.inference.speaker API 文档（SpeechBrain） | https://speechbrain.readthedocs.io/en/latest/API/speechbrain.inference.speaker.html | 2026-12-18；已开 | `SpeakerRecognition.from_hparams(source="speechbrain/spkrec-ecapa-voxceleb", ...)`；`verify_batch(wavs1, wavs2, ..., threshold=0.25)` 用 cosine distance，输入需 16kHz，返回 score/prediction；`threshold` 可按余弦距离调整。 |
| Resemblyzer README 与 LICENSE（Resemble AI） | https://raw.githubusercontent.com/resemble-ai/Resemblyzer/master/README.md ；https://raw.githubusercontent.com/resemble-ai/Resemblyzer/master/LICENSE | 2026-12-18；已开 | 256 维 voice encoder；speaker verification 流程为「create a voice profile ... from a few seconds of speech (5s - 30s)」再拒绝低于阈值；CPU/GPU 可跑；「works best on English language only」；fake speech detection 自述 modest；代码 Apache-2.0。 |
| pyannote/embedding 模型卡（Hugging Face / pyannoteAI） | https://huggingface.co/pyannote/embedding | 2026-12-18；已开（resolve README） | MIT、gated；基于 x-vector TDNN + SincNet；整段或滑窗提取；用 cosine distance 在 VoxCeleb1 test 上报告 2.8% EER（不加 VAD/PLDA，作者报告），并称加 VAD/PLDA 可能更好；滑窗示例 `duration=3.0, step=1.0`。 |
| pyannote speaker_verification.py 源码（pyannoteAI） | https://raw.githubusercontent.com/pyannote/pyannote-audio/main/src/pyannote/audio/pipelines/speaker_verification.py | 2026-12-18；已开 | 可选依赖 SpeechBrain、NeMo、onnxruntime；内含最小样本数/过短输入处理等实现细节；说明不同 embedding 后端可插拔，不改变「声纹只是相似度证据」的事实。 |
| 3D-Speaker README（ModelScope） | https://raw.githubusercontent.com/modelscope/3D-Speaker/main/README.md | 2026-12-18；已开 | 模型表：ECAPA-TDNN 20.8M、CAM++ 7.2M、ERes2NetV2 17.8M、ERes2Net-large 22.46M；VoxCeleb1-O EER 分别 0.86%、0.65%、0.61%、0.52%（作者报告，仅作模型能力量级参考，不可迁移）。 |
| 3D-Speaker 语料论文（arXiv:2306.15354） | https://arxiv.org/abs/2306.15354 | 2026-12-18；已开摘要 | >10,000 说话人、多设备/多距离/多方言同时录制；用于评估域偏移与解耦，不提供「桌面通话已解决」的证据。 |
| ASVspoof 5: Crowdsourced Speech Data, Deepfakes, and Adversarial Attacks at Scale（arXiv:2408.08739） | https://arxiv.org/abs/2408.08739 | 2026-12-18；已开摘要 | 第 5 届 spoofing/deepfake 检测挑战；采用众包多说话人、多声学条件，首次加入对抗攻击；摘要结论：攻击显著削弱基线系统，提交方法有提升。 |
| ASVspoof 官网（ASVspoof 社区） | https://www.asvspoof.org/ | 2026-12-18；访问返回 503，未核实 | 仅能确认站点入口与搜索摘要；评估计划 PDF 本次未打开。反欺骗结论以上述 arXiv 论文与实际 Open 来源为准。 |

## 3. 唤醒词 / 关键词检测（wake word / KWS）

| 项目 | 本地/云端 | 许可与接入成本 | 能力与风险 |
|---|---|---|---|
| openWakeWord | 本地 Python，ONNX Runtime/TFLite | Apache-2.0；模型/代码开源 | 16-bit/16kHz PCM，80ms 帧倍数；每帧输出 0–1 唤醒分；可用 VAD 门控和自定义 verifier；预训练「hey jarvis」等；可用 TTS 合成数据训练自定义唤醒词；官方 web 示例存在但浏览器内直接推理仍需验证 |
| Picovoice Porcupine | 本地，官方支持浏览器 Web SDK | 代码仓 Apache-2.0，但需 Picovoice AccessKey；商业/免费额度条款未核实 | 始终监听、低算力、跨平台、含中文普通话；自定义唤醒词在 Console 训练；模型/服务授权不能假定等同仓库代码许可 |
| Snowboy | 本地 | 原 KITT.AI 产品已停止；仓库无明确标准 SPDX | 2020-03-18 公告称 2020-12-31 前关闭所有产品与官网/API，GitHub 仅社区支持；原仓库未 archived 但最后 push 2021-10-13；不适合新生产依赖 |
| Vosk | 本地离线 ASR，可做受控词表 KWS | 开源；Apache-2.0（API 仓库） | README 自称 20+ 语言、模型约 50MB、流式 API、可重配词表；示例用 JSON phrase list + `[unk]` 约束解码。它是 ASR 词表约束，不是专用超轻唤醒模型，运行成本/误唤醒需实测 |

**本地 always-on vs 云端**：本地唤醒的优势是网络无关、隐私（原始麦克风不出端）、延迟稳定、可离线降级；代价是模型小、跨口音/噪声误唤醒与漏唤醒要靠现场调，且中文自定义词需要训练/授权。云端 ASR/大模型适合「已经被判定为在叫她」之后的识别与理解，不适合把 always-on 原始音频常驻上传；每段都传云会放大隐私、流量、延迟和费用。产品上应把「唤醒/门控」放本地，把「理解/生成」放云端或本地大模型。

### 3.1 来源与核实

| 来源（标题/发布方） | URL | 访问与核实 | 关键结论摘录 |
|---|---|---|---|
| openWakeWord README 与 LICENSE（dscripka） | https://raw.githubusercontent.com/dscripka/openWakeWord/main/README.md ；https://raw.githubusercontent.com/dscripka/openWakeWord/main/LICENSE | 2026-12-18；已开 | Apache-2.0；安装默认 ONNX Runtime，Linux 另支持 tflite；输入 16-bit 16kHz PCM，帧长建议为 80ms 倍数；默认阈值 `0.5`，鼓励按环境调；VAD 阈值可减少非语音误报；可训练 custom verifier 适配特定声音；更新日志提到 `examples/web`。 |
| Porcupine README 与 LICENSE（Picovoice） | https://raw.githubusercontent.com/Picovoice/porcupine/master/README.md ；https://raw.githubusercontent.com/Picovoice/porcupine/master/LICENSE | 2026-12-18；已开；定价页未核实 | 代码仓 Apache-2.0；需从 Picovoice Console 获取 AccessKey；本地 always-listening；支持 Chrome、Safari、Firefox、Edge；语言含中文普通话；厂商自述性能对比（11x 更准/6.5x 更快）为厂商基准，未复测；模型/商业条款未核实。 |
| Snowboy README 与仓库状态（KITT.AI） | https://raw.githubusercontent.com/Kitt-AI/snowboy/master/README.md ；https://api.github.com/repos/Kitt-AI/snowboy | 2026-12-18；已开 | README 置顶公告：KITT.AI 计划 2020-12-31 前关闭 Snowboy/NLU/Chatflow，官网/API 下线，GitHub 保持开放但仅社区支持；GitHub API `archived:false`、`pushed_at:2021-10-13`。后继 `seasalt-ai/snowboy` API 显示最后 push 2021-05-04、14 open issues（已开 API），不能视为活跃维护。 |
| Vosk README 与 Python 关键词示例（alphacep） | https://raw.githubusercontent.com/alphacep/vosk-api/master/README.md ；https://raw.githubusercontent.com/alphacep/vosk-api/master/python/example/test_words.py | 2026-12-18；已开 | README：离线开源 ASR，20+ 语言，模型约 50MB，流式 API、可重配词表、说话人识别；示例 `KaldiRecognizer(model, rate, '["oh one two three", ... , "[unk]"]')` 并用 `SetGrammar` 动态换词表，证明可做受限词表 KWS，但并非独立唤醒引擎的延迟/准确率数据。 |
| ONNX Runtime Web 文档（Microsoft ONNX Runtime） | https://onnxruntime.ai/docs/tutorials/web/ | 2026-12-18；已开 | 浏览器内可用 `onnxruntime-web`；CPU 用 WebAssembly（wasm，支持全部 ONNX 算子），GPU 可选 WebGL/WebGPU/WebNN（只支持算子子集）；文档强调模型要小到适合弱端设备；优点是本地/离线/隐私/省云成本，也可退到 `onnxruntime-node` 服务端。 |

## 4. 多人对话中的 addressee detection / recognition

### 4.1 研究结论

- **文本/对话结构路线**：ACL 2019 的 W2W 模型在 Ubuntu Multi-Party Conversation Corpus（文本聊天）上补全缺失 addressee；ACL 2016 的 Ouchi & Tsuboi 用静态/动态建模联合选 addressee 与 response。它们说明「历史对话、角色关系、回复对象」有预测力，但不是声学语音，不能直接解决外放背景音。
- **声学风格路线**：Shriberg 等（Interspeech 2013）发现人对系统说话 vs 对人说话时，节奏（rhythm）与发声用力（vocal effort）会改变；这些特征不需要 ASR 输出、不需要说话人归一化或对话上下文，只需开头「first couple seconds of speech」，并优于基于词法的模型。这对外放、短句、无唤醒词场景很关键，但需要针对中文/阿澈重新训练/校准。
- **声学+文本+多模态**：Akhtiamov 等（Interspeech 2017）用声学、句法、词汇三层特征，最佳元分类器 UAR=0.917，超过使用头部朝向的 baseline，且性能受 ASR 准确率影响。说明多信号融合优于语音单信号，也说明 ASR 错误会传导。
- **设备导向（device-directed）检测**：Mallidi 等（arXiv:1808.02504 / Interspeech 2018）专门区分 device-directed query 与 background speech；模型结合声学 LSTM、ASR 1-best LSTM 和 ASR decoder 特征。摘要报告单独 ASR decoder、声学 embedding、1-best embedding 的 EER 分别为 9.3%、10.9%、20.1%，融合后 5.2%（相对提升 44%）。应用正是拒绝误唤醒和无唤醒词 follow-up——与 Lysmor 最接近，但测试集是其内部数据，5.2% 不可直接当作 Lysmor 指标。
- **AMI 语料**：AMI 是 100 小时多模态会议录音，约三分之二为角色扮演设计会议，其余为自然会议；信号/转写/部分标注以 CC BY 4.0 发布。已开 annotation 页确认有 dialogue acts 标注和 Focus of Attention（头部朝向+eye gaze）标注；题名含 addressee 的 Dialogue Act and Addressee 标注手册 PDF 仅见搜索摘要（「mark the addressee(s) for each dialogue act」），PDF 本体未打开，具体标注字段/一致性标**仅摘要，未核实**。它仍是会议室多人语料，不等于一对一通话或外放场景。
- **产品做法**：Google Assistant「Continued Conversation」是公开可核查的 follow-up 方案：约 10 秒内无需每次说「Hey Google」，用语音和传感器信号（语音、陀螺仪、加速度、旋转）判断是否在继续对话，传感器信号端侧处理，判定继续时音频才可能发 Google 服务器；可用「Thanks, Google」或点击结束。它本质是唤醒后限时连续对话 + 端侧信号门控，不是公开的完整 side-conversation 分类器。智能音箱/车载内部如何区分旁边的人与助手，公开资料不足，标**未核实**；可见的通用产品手段是唤醒词门槛、follow-up window、Voice Match/多用户声纹与显式结束词。
- **gaze**：会议室研究可用摄像头/头朝向，Akhtiamov baseline 即用了 head orientation；Lysmor 当前是桌面通话，若无摄像头或无校准，不应把 gaze 作为主信号；未来可选端侧视觉，但隐私与收益需单独立项。

### 4.2 来源与核实

| 来源（标题/发布方） | URL | 访问与核实 | 关键结论摘录 |
|---|---|---|---|
| Who Is Speaking to Whom? Learning to Identify Utterance Addressee in Multi-Party Conversations（Le 等，EMNLP-IJCNLP 2019 / ACL Anthology） | https://aclanthology.org/D19-1199/ | 2026-12-18；已开 | 提出 who-to-whom（W2W）联合建模 users 与 utterances，补全会话中缺失 addressee；在 Ubuntu Multi-Party Conversation Corpus 上优于基线。注意该语料是文本多方可对话。 |
| Addressee and Response Selection for Multi-Party Conversation（Ouchi & Tsuboi，EMNLP 2016 / ACL Anthology） | https://aclanthology.org/D16-1231/ ；摘要核对：https://api.semanticscholar.org/graph/v1/paper/DOI:10.18653/v1/D16-1231?fields=title,abstract | 2026-12-18；已开 ACL 页面与 Semantic Scholar API | 研究多方对话中的 addressee 与 response 选择；提出 static/dynamic 两种建模框架，并创建多方对话语料；RNN 模型在多 agent 对话中预测 addressee/response。 |
| Towards Automatic Addressee Identification in Multi-party Dialogues（Jovanovic & op den Akker，SIGDIAL 2004 / ACL Anthology） | https://aclanthology.org/W04-2317/ | 2026-12-18；已开 ACL 页面（页面未载摘要；PDF 未开） | 早期自动 addressee 识别工作，标题与出处已核实；正文细节本次未核实，不引具体结论。 |
| Addressee detection for dialog systems using temporal and spectral dimensions of speaking style（Shriberg、Stolcke、Ravuri，Interspeech 2013 / ISCA Archive） | https://www.isca-archive.org/interspeech_2013/shriberg13_interspeech.html | 2026-12-18；已开（DOI 重定向） | 研究 rhythm 与 vocal effort 两个说话风格维度；特征无需 ASR 输出、会话归一化、说话人归一化或对话上下文；检测效果优于基于识别词的 lexical 模型；模拟在线实验显示只需开头「first couple seconds of speech」；跨语料（ATIS/ICSI）有合理泛化。 |
| Speech and Text Analysis for Multimodal Addressee Detection in Human-Human-Computer Interaction（Akhtiamov 等，Interspeech 2017 / ISCA Archive） | https://www.isca-archive.org/interspeech_2017/akhtiamov17_interspeech.html | 2026-12-18；已开（DOI 重定向） | 研究 acoustical、syntactical、lexical 三层分析；最佳元分类器 UAR=0.917，较使用 head orientation 的强 baseline 约高 9%；还分析了 addressee 检测对 ASR 准确率的依赖。 |
| Device-directed Utterance Detection（Mallidi 等，Interspeech 2018；arXiv:1808.02504） | https://arxiv.org/abs/1808.02504 | 2026-12-18；已开摘要 | 分类 device-directed queries vs background speech，用于拒绝 false wake-up 与无唤醒词 follow-up；LSTM 处理声学特征与 ASR 1-best，DNN 融合 decoder 特征；EER：ASR decoder 9.3%、acoustic 10.9%、1-best 20.1%，融合 5.2%（44% relative improvement）。 |
| Multi-modal modeling for device-directed speech detection using acoustic and linguistic cues（Sato 等，Acoustical Science and Technology 2023 / J-STAGE） | https://www.jstage.jst.go.jp/article/ast/44/1/44_E2269/_article | 2026-12-18；已开元数据页，摘要正文未核实 | 题录/关键词核实为 device-directed speech detection、multi-modal、utterance classification、attention；具体方法与数据本次仅题录，不作数值引用。 |
| AMI Meeting Corpus 主页与 Annotation 页（University of Edinburgh） | https://groups.inf.ed.ac.uk/ami/corpus/ ；https://groups.inf.ed.ac.uk/ami/corpus/annotation.shtml | 2026-12-18；已开 | 主页：100 小时会议，约 2/3 场景式设计会议，其余自然会议；信号/转写/部分标注 CC BY 4.0。Annotation 页：有 Dialogue Acts，以及 Focus of Attention 跟踪 head orientation 与 eye gaze 标注；页面未逐项展开 addressee 字段。 |
| Guidelines for Dialogue Act and Addressee Annotation Version 1.0（AMI / University of Edinburgh） | https://groups.inf.ed.ac.uk/ami/corpus/Guidelines/dialogue_acts_manual_1.0.pdf | 2026-12-18；仅搜索摘要，PDF 未打开，未核实 | 搜索摘要显示该手册用于 dialogue act 与 addressee 标注，并要求「mark the addressee(s) for each dialogue act」；具体编码/可靠性需读 PDF。 |
| Have a conversation with Google Assistant（Google Assistant Help） | https://support.google.com/assistant/answer/10004407?hl=en | 2026-12-18；已开 | Continued Conversation：Pixel 4 起、部分英语地区；开启后助手在回答后继续听约 10 秒；用语音与陀螺仪/加速计/旋转等传感器判断是否继续，传感器信号端侧处理；判定继续时音频可能发服务器；说「Thanks, Google」等可结束。 |

## 5. TS-VAD、多说话人区分，以及与 AEC 残余回声/双讲结合

### 5.1 研究原型

- **TS-VAD（Target-Speaker VAD）**：不先聚类再分段，而是对每个已注册/已知说话人逐帧预测 activity；输入声学特征 + 每个说话人的 i-vector，i-vector 可从强聚类 diarization 迭代得到，并扩展到多麦克风。CHiME-6 上作者报告比基线 x-vector 系统降低 >30% 绝对 DER。这证明「针对阿澈这个目标人做 VAD」可行，但它需要说话人表征/初始化，是研究级模型，本次未核实有可直接装进浏览器的成熟实现。
- **Personal VAD**：以目标说话人 embedding 或 SV score 为条件，每帧输出 non-speech/target-speaker speech/non-target-speaker speech 三类；摘要报告最优设置下 130K 参数模型能超过「独立 VAD+说话人识别」的基线，并明确用于流式端侧 ASR 门控、减少算力与电量，尤其适合不想用关键词检测的场景。这是对本需求最贴近的原型，但仍需中文/桌面外放/双讲数据验证与移动端/浏览器移植。
- **VoiceFilter**：目标说话人提取/分离，不是 addressee 判定；用目标 embedding 对混合频谱做 mask，降低多说话人 ASR 的 WER，同时对单说话人 WER 影响很小。若旁人说话污染阿澈 ASR，可作为侧车预处理选项，但会引入失真、延迟和算力，不建议第一阶段上。

### 5.2 AEC、残余回声与双讲（工程分析）

- **浏览器 AEC 约束语义**：MDN 说明 `echoCancellation: true` 由浏览器决定取消哪些声音，必须至少尝试 `remote-only`、并应尝试 `all`；`false` 完全不消回声；不同浏览器可能不支持具体类型，普通布尔约束不保证强制。规范只暴露约束/设置，**不提供回声参考波形、残余回声概率或 AEC 收敛度**。
- **AEC3 参考实现**：WebRTC AEC3 使用 render（播放）参考与 capture 输入，接收可选外部音频缓冲延迟估计，并有外部检测到 echo leakage 的状态接口；`transparent_mode.cc` 注释说明它会根据滤波器收敛在 normal/transparent 状态间切换、在耳机时减少 echo suppression。可见工程上「AEC 不是一刀切静音，而是自适应抑制」，双讲时过度抑制会伤近端人声，抑制不足则残响触发误判。
- **双讲（double-talk）场景**：助手 TTS 外放时，阿澈同时开口，麦克风同时含近端人声 + 残留回声 + 背景音。仅看 RMS/VAD 无法区分「阿澈打断」与「她自己的残响/电视」。可行组合是：先用播放状态/参考能量与相干性判断残响；用声纹确认近端像阿澈而不是 TTS 音色/旁人；要求连续多帧超过阈值再升级（先 duck/suspend，再 commit）；播放结束后保留短 follow-up window。
- **Lysmor 现状（读码核实，不是网上来源）**：`dsh-plugin/lysmor-companion/lib/client.js:4039` 以 `echoCancellation:true, noiseSuppression:true, autoGainControl:true` 取麦；`src/audio/capture.js` 用 AudioWorklet 单声道、每 6144 帧（48k 约 128ms）送 RMS+PCM 并降到 16k，旧浏览器回退 MediaRecorder；播放时已有 `SPEECH.isAudible()` 与 3 秒 AEC 热身/三段式 barge。风险是：当前语音可能由页面 WebAudio 播 TTS，浏览器 AEC 是否把这种**本地应用播放**纳入参考，规范未保证，必须实测；若不足，残响会被 RMS/VAD 当成用户开口。

### 5.3 来源与核实

| 来源（标题/发布方） | URL | 访问与核实 | 关键结论摘录 |
|---|---|---|---|
| Target-Speaker Voice Activity Detection: a Novel Approach for Multi-Speaker Diarization in a Dinner Party Scenario（Medennikov 等，Interspeech 2020；arXiv:2005.07272） | https://arxiv.org/abs/2005.07272 | 2026-12-18；已开摘要 | TS-VAD 对每个说话人逐帧预测 activity；输入声学特征（如 MFCC）+ 每个说话人 i-vector，i-vector 可从强聚类 diarization 迭代估计；有单/多麦克风扩展；CHiME-6 作者报告比 x-vector 基线降低 >30% 绝对 DER。 |
| Personal VAD: Speaker-Conditioned Voice Activity Detection（Ding 等，Odyssey 2020；arXiv:1908.04284） | https://arxiv.org/abs/1908.04284 | 2026-12-18；已开摘要 | 以目标说话人 embedding 或 speaker verification score 为条件，每帧输出 non-speech/target speaker speech/non-target speaker speech 三类；用于流式端侧 ASR 门控，减少算力与电量；最优设置下 130K 参数模型超过独立 VAD+说话人识别基线。 |
| VoiceFilter: Targeted Voice Separation by Speaker-Conditioned Spectrogram Masking（Wang 等，Interspeech 2019；arXiv:1810.04826） | https://arxiv.org/abs/1810.04826 | 2026-12-18；已开摘要 | 用参考音频得到目标说话人 embedding，再对混合频谱生成 mask 做目标语音分离；作者报告多说话人上显著降低 ASR WER，单说话人 WER 退化很小。它是提取而非 addressee 判定。 |
| MediaTrackConstraints: echoCancellation（MDN Web Docs / Mozilla） | https://developer.mozilla.org/en-US/docs/Web/API/MediaTrackConstraints/echoCancellation | 2026-12-18；已开 | `true` 时浏览器决定移除哪些声音，必须至少像 `remote-only`、应尽量像 `all`；`false` 不消回声；`remote-only` 只移来自 RTCPeerConnection 远端的声音；浏览器不支持具体类型时不报错，除非使用 `exact`。只控制麦克风采集设置，不暴露参考/残余分数。 |
| WebRTC AEC3 `echo_canceller3.h` 与 `transparent_mode.cc`（WebRTC 项目） | https://webrtc.googlesource.com/src/+/refs/heads/main/modules/audio_processing/aec3/echo_canceller3.h ；https://raw.githubusercontent.com/webrtc-mirror/webrtc/main/modules/audio_processing/aec3/transparent_mode.cc | 2026-12-18；已开（官方页 + 镜像源码） | 头文件：`ProcessCapture`、可选 `SetAudioBufferDelay`、外部 echo leakage 状态接口；`transparent_mode.cc`：分类器用 HMM 在 normal/transparent 间切换，以减少耳机场景的 echo suppression；说明 AEC 是状态自适应系统，不是恒定 gate。 |

## 6. 综合：无唤醒词时「是否在对助手说话/是否回应」的信号融合

### 6.1 各信号能回答什么、代价在哪

| 信号 | 主要回答 | 误报/漏报代价 | 主要失效场景 | 建议角色 |
|---|---|---|---|---|
| 播放状态 + AEC 参考/残留回声 | 「她是否正在外放？麦克风里是否只是她的残响？」 | 误删真人打断→用户觉得打断无效；漏删残响→她自问自答/自我打断 | 本地 WebAudio 播放未被 AEC 参考；蓝牙/外放音量变化；双讲 | 必选门控；优先做半双工兜底，再升级全双工 |
| VAD / 能量 | 「有没有人声/声音事件？」 | 误报：电视/旁人/残响；漏报：轻声/短 yes/no | 背景电视、键盘、音乐、AEC 残余 | 召回门；只做算力开关，不单独决定回应 |
| 唤醒词 / 按钮 / push-to-talk | 「是否明确叫助手？」 | 唤醒误报打断对话；漏报因发音/方言需重说 | 自定义中文唤醒词、远场、环境噪 | 明确交互高置信入口；无唤醒词仅作辅助特征 |
| 声纹匹配（enroll 阿澈） | 「这段像不像阿澈？」 | 误接受：旁人/电视中相似嗓音、重放；误拒绝：病中/情绪/外放/新麦 | 1–2s 太短、跨设备、噪声、情绪、合成音 | 硬约束之一：非阿澈不应触发；阿澈分数仅作证据，不作安全认证 |
| 说话人分离 / diarization | 「谁在什么时段说话、有几个人？」 | 人数错、短轮次丢、重叠错；算力/延迟高 | 1 秒级、重叠、远场、背景电视 | 离线/异步上下文；检测到多人后用于归属与日志 |
| ASR 文本 + 语义/对话连续性 | 「这句话在叫 TA 吗？是在接上一轮吗？」 | 语义误判、ASR 错、旁人对我的称呼也可能命中 | 同音、背景对话、反讽、多人同时说话 | 主要二次确认；结合上轮是否在等回答与 follow-up 窗口 |
| TS-VAD / Personal VAD | 「此刻是否目标用户在说话？」 | 需要目标 embedding，模型/数据域偏移；误切近端 | 中文、桌面外放、双讲未验证 | 实验项；未来替代粗粒度「VAD+声纹」 |
| 摄像头 gaze/姿态 | 「是否看向设备？」 | 误判转头/看屏幕；隐私与权限 | 桌面无摄像头、视频通话另有画面 | 可选附加证据，不作主路径 |

### 6.2 代价不对称与阈值策略

- **主动插话采用 precision-first**：没有任何显式调用时，只有「残响判定为非播放 + VAD + 阿澈声纹高分 + 至少一个文本/对话连续性证据」才进入回答；宁可先进入 listening 状态或轻声确认，不直接长篇回答。
- **显式调用采用 recall-first**：唤醒词、按钮、push-to-talk、刚结束回答的 follow-up window 内命中，优先响应；但仍然拒绝声纹明显不匹配的旁人（或按角色区分）。
- **分层回应**：低置信只做 UI 提示/等待下一段（不调用 LLM/TTS）；中置信做短确认（「嗯？」）或本地缓存；高置信才完整回应。这样把误报的社交/隐私代价降级，同时避免漏报。
- **自问自答保护**：只要 `SPEECH.isAudible()` 且没有满足「残响门控 + 阿澈声纹 + 语义」证据，不应把麦克风能量当作 user turn；播放结束后的 0.5–1.5 秒静默再打开高敏 follow-up。

### 6.3 冷启动与降级路径

1. **未注册声纹（cold start）**：不启用「自动识别阿澈」；只用唤醒词/按钮/push-to-talk + VAD + 语义。首次注册由用户明确授权并录多句（建议在不同距离/音量下采集）后再上线声纹软判定。
2. **AEC 不足/无参考**：降级半双工——播放时忽略麦克风（或只允许显式按钮/唤醒打断）；播放完开短 follow-up window；不要用播放中的 RMS 直接 commit 打断。
3. **噪声/多人/电视**：提高阈值并收紧为「必须唤醒词或文本明确指代」；diarization 只在采集后异步运行；必要时只输出字幕/待确认，不自动说话。
4. **短语音/低置信**：维持候选状态，等下一段累积；若 1–2 秒后仍不确定，可轻量提示「你叫我？」而不是生成完整回复。
5. **模型/侧车不可用**：立即退回现有按钮/输入框/唤醒词路径，保留已识别文本，不阻塞通话。

### 6.4 建议判定顺序（工程伪代码，非外部来源）

```text
每帧（~128ms）:
  playback = SPEECH.isAudible()
  if playback and not explicit_button_or_wake:
      进入 echo_gate：只允许明确打断事件，不以 RMS 直接 commit
      若声纹/语义尚不足以证明是阿澈，丢弃本帧
  if not vad(frame):
      清空候选对话；保持 listening/idle
  candidate = 累积 1.5–3s 语音片段
  evidence = {
      user_match: voiceprint(candidate) 是否像阿澈,
      other_match: 是否更像旁人/电视/合成音,
      wake: local_wakeword(candidate) 是否命中,
      text: ASR 后是否含称呼/求助/追问等对助手线索,
      continuity: 上一轮是否 assistant 结束且在 follow-up 窗口,
      residual_echo: 与播放参考的相关性/回声门控是否仍高
  }
  if evidence.residual_echo and not explicit_button_or_wake:
      标记为自回声；不回应
  if evidence.user_match is low and evidence.wake is false:
      不回应；仅保留字幕/低置信提示
  if evidence.wake or explicit_button:
      走高召回回复路径（仍可拒绝声纹明显不符的旁人）
  elif evidence.user_match is high and (evidence.text or evidence.continuity):
      走自动回应路径；先用短确认或直接短语，再决定长回答
  else:
      只更新候选状态/UI listening；不调用 LLM/TTS
```

## 7. 对 Lysmor 的启示

### 7.1 已知现状（读码核实，仅用于落地判断）

- 浏览器端已有完整音频管线：`getUserMedia({audio:{echoCancellation:true, noiseSuppression:true, autoGainControl:true}})`、AudioWorklet 采集单声道 PCM、每 ~128ms RMS 批次、16k WAV、MediaRecorder 回退；已有播放状态 `SPEECH.isAudible()`、3s AEC 热身和三段式 barge（duck→suspend→commit）。
- 仓库已有本地实验资产：`code/lab/voice/speaker_lib.py` 用 ONNX Runtime 跑 WeSpeaker ResNet34 256 维、CPU 推理并算 cosine；`code/lab/voice/voice_loop.py` 用 Silero VAD ONNX 切句，并有「TA/伴侣/在吗/小家伙」等关键词逻辑。它们目前在 lab 隔离，未接入插件主链路，但说明 Python 侧车/本地 ONNX 路线不是从零开始。
- 浏览器只读音频可拿到的是 **AEC/降噪/AGC 处理后的麦克风流**（当前代码），以及自己播放的 TTS 样本/播放状态；拿不到 AEC 的残余回声分数、回声参考波形或系统级 loopback。若改成 `echoCancellation:false` 可拿更「原始」的麦流，但会失去浏览器 AEC，且是否可与 AEC 流并存需实测。

### 7.2 能力边界：浏览器、ONNX/WebAssembly，还是 Python 侧车

- **浏览器内可做**：AudioWorklet 实时 PCM/RMS；`onnxruntime-web` 以 WebAssembly 在 CPU 跑小 ONNX 模型（全部算子），或用 WebGPU/WebGL 加速部分模型；本地唤醒可评估 Porcupine Web SDK（需 AccessKey/条款核查）或把 openWakeWord/自训小模型移植到 `onnxruntime-web`（**需实验**，README 只确认 ONNX/TFLite Python 与 web 示例存在，不保证浏览器内开箱即用）。
- **浏览器内不适合直接做**：pyannote community-1（PyTorch 离线 pipeline、gated、模型重）、3D-Speaker 整包、NeMo Sortformer/流式 diarization 全量；它们可作为 Python 侧车/本地服务对保存的片段异步跑。`Simple Diarizer` 虽轻但 GPLv3 + 离线聚类，不进入插件主路径。
- **Python 侧车最现实**：复用现有 Silero VAD ONNX 与 WeSpeaker ResNet34 ONNX 做「VAD → 1.5–3s 片段 → 声纹分」；延迟、CPU 占用、跨平台（Windows 桌面）与模型许可需实测/核对。若需要系统级回声参考（例如捕获系统播放做 AEC/互相关），Python 侧车比纯浏览器更可行，但会新增权限、延迟与回声参考同步问题，列为实验而非首版依赖。
- **云端**：原始 always-on 音频不上云；只在本地门控/唤醒后发送受控片段，或复用已有 ASR 返回的文本做语义二次判定；隐私、断网、费用与延迟均优于「全部上云」，但需要真实验收。

### 7.3 建议的分层信号方案（按上线顺序）

| 层级 | 位置 | 信号/动作 | 目的与降级 |
|---|---|---|---|
| L0 硬门控 | 浏览器（已有） | 播放状态 `SPEECH.isAudible()`；默认半双工：播放中不把麦克风当 user turn；保留现有显式打断/按钮路径 | 先消灭「自己回声触发自己」的最高危误报；AEC 不足时仍安全 |
| L1 轻量存在性 | 浏览器 AudioWorklet | RMS/能量 + 可选 Silero VAD ONNX（现有 worklet 可升级） | 只在有人声时唤醒后续模型/ASR；VAD 绝不单独触发回应 |
| L2 明确调用 | 浏览器本地 | 唤醒词（openWakeWord 自定义「TA」等，或条款可接受的 Porcupine）、按钮/push-to-talk、可选结束词 | 高置信入口；唤醒词模型本地跑，减少常驻云端上传；准备自定义词训练与误唤醒评测 |
| L3 声纹软判定 | 浏览器 ONNX（原型）或现有 Python 侧车 | 对 L1 切出的 1.5–3s 片段算 WeSpeaker/CAM++ embedding，对比阿澈注册模板；输出连续分数而非硬标签；旁人与 TTS 音色分别建负样本 | 区分阿澈 vs 旁人/电视；短片段低置信不硬判；跨麦/情绪阈值复标；不用作安全认证 |
| L4 语义与连续性 | ASR 文本 + 宿主状态 | 对候选片段做轻量 addressee 二分类/规则：称呼（TA/在吗/帮我…）、是否承接上一轮、前一段是否 assistant 在等待；可选声学风格特征 | 补足声纹不分的旁人对谈；只对已通过 L0/L1 的片段运行，避免全量云端 |
| L5 多说话人上下文 | Python 侧车/离线 | 对保存片段异步跑 pyannote community-1 或 NeMo/3D-Speaker 离线 diarization；记录「有第三说话人」标志 | 不进入实时首版；用于复盘误报、改进负样本与未来多人场景 |
| L6 研究项 | 离线/实验 | TS-VAD/Personal VAD/VoiceFilter、浏览器内 ONNX 唤醒/声纹、端侧 gaze | 用数据证明收益后再替换 L3/L4；不先承诺实时全双工 |

### 7.4 必须做的实验（验收前）

1. **AEC 自回声基线**：在 0/25/50/100% 音量、耳机/外放、不同麦克风下，播放 Lysmor 自己的 TTS，记录 `echoCancellation:true/false` 时麦克风 RMS/VAD 触发率、3s 热身是否够、barge 误触发率；确认浏览器 AEC 是否真的消本地 WebAudio 播放。
2. **addressee 小样本集**：采集/标注至少四类音频各 20–30 条（叫阿澈、阿澈对旁人、电视/播客、旁人叫阿澈），覆盖 1s/2s/3s、正常/小声/情绪化、耳机/外放；分别报告 VAD、唤醒词、声纹、语义与融合的召回/误报，不只看一个总准确率。
3. **声纹阈值重标定**：用现场麦克风比较 5s/10s/20s 注册时长，做 ROC/EER/FAR@FRR 表，测试与 TTS 音色、旁人、电视播客的区分；明确 1s 低置信规则与拒识路径。
4. **浏览器端 ONNX 原型**：将现有 WeSpeaker Onnx（或更小模型）与候选唤醒模型通过 `onnxruntime-web` 在目标浏览器/WASM 跑，测 p50/p95 延迟、内存、掉帧、主线程卡顿，再与 Python 侧车对比。
5. **双讲/打断实验**：在 TTS 播放中叠加阿澈打断、旁人说话、电视声，测试 L0 半双工与升级版「残响门控 + 声纹 + 连续帧」的误报/漏报，确定 duck/suspend/commit 的窗口与恢复策略。

### 7.5 最终归类

- **业界成熟可直接借鉴**：AudioWorklet/WebAudio 采集与播放状态、WebRTC 风格 AEC 约束（但需验证本地播放）、本地 VAD/ONNX 小模型、openWakeWord（/Porcupine 视条款）、SpeechBrain/WeSpeaker/Resemblyzer/pyannote embedding 的 enrollment+cosine 打分思路、Google Continued Conversation 式 follow-up window 与本地端侧门控。
- **研究原型或闭源不确定**：TS-VAD、Personal VAD、VoiceFilter、多模态 addressee 分类器、pyannoteAI live diarization、智能音箱/车载内部 side-conversation 策略；需自建数据和实测，不可直接当产品指标。
- **对本需求不适用或先不做**：Simple Diarizer（GPLv3、离线聚类、重叠按中点切分）、Snowboy（官方已停服/无维护）、pyannote community-1 直接进浏览器实时链路、全量在线 diarization、把声纹当安全认证、always-on 原始音频上云。

---

## 附：本次未核实/受限项

- `pyannote/speaker-diarization-3.1` 的模型卡完整正文与实时性描述（HF 页面/README 抓取超时；仅 API metadata 核实）；pyannoteAI 文档 live audio 仅搜索摘要。
- AMI addressee 标注手册 PDF 正文（抓取工具无法解析 PDF；仅搜索摘要），以及 AMI 中 addressee 字段的人工一致性/具体标签统计。
- 1–3 秒中文桌面外放场景的声纹 EER/FAR/FRR、情绪/感冒/跨麦影响的量化数值：本次没有找到可迁移的公开数据，须以 Lysmor 自采样本实验为准。
- Porcupine 模型/商业授权与价格页、Snowboy 后继 fork 的维护承诺、所有预训练模型权重各自许可（尤其 ModelScope/NGC/pyannote gated 条款）：只能按公开仓库许可证标注，上线前应逐项复核。
