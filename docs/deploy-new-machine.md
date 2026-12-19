# 新机部署说明（Lysmor · DSH 插件 · MiMo 语音 · Live2D）
> **文档状态：canonical（当前有效设计/规范）** · 导航见 [DESIGN-INDEX.md](DESIGN-INDEX.md)

> 适用对象：在一台**全新的 Windows 电脑**上部署本仓库的 DSH 插件形态（`dsh-plugin/lysmor-companion`），并可选启动仓库根目录的旧 Web/视频参考栈。
> 本文以当前仓库真实代码为准；密钥只写本机，不入库、不进日志、不进聊天回复。

## 0. 架构与目录速览

| 路径 | 作用 | 是否进 Git |
| --- | --- | --- |
| `dsh-plugin/lysmor-companion/` | DSH 插件（ESM，入口 `lib/index.js`；源码 `src/`，构建 `node build.mjs` 只复制 `src → lib`） | 源码/构建产物进 Git；本地测试模型不进 |
| `runtime/fish_runtime/` | 鱼脑运行时、长期记忆、工具与本地服务 | 代码进 Git；`data/` 与密钥不进 |
| `code/`、`setup/`、`desktop/` 等 | 根仓库旧 Web/视频/桌宠参考栈（当前维护重点是 DSH 插件） | 代码进 Git；本机数据/模型不进 |
| `~/.dsh/lysmor-companion/` | 插件本机配置与状态（`config.json`、`session-state.json`、`voice-out/`、`outbox/` 等） | **永不进 Git** |
| `assets/live2d/model/deepseek-niang/` | 临时测试形象 DeepSeek娘 v4z7（本地下载，CC BY-NC-SA 4.0） | **被 `.gitignore` 忽略、npm 打包排除** |
| `data/` | 长期记忆/社交等运行数据 | 不进 Git，新机为空；迁移需单独备份 |

## 1. 前置环境

- **Windows 10 / 11**（主支持平台；仓库脚本为 `.cmd`，CI 为 `windows-latest`）。
- **Python 3.12**（推荐；CI 与根 README 使用 3.12，本机 3.11.9 亦可运行）。安装时勾选 **Add python.exe to PATH**。
- **Node.js 22+**（CI 使用 Node 22；本机实测 v22.23.4）。
- **Git**（需要能访问 `https://github.com/cxin21/Lysmor.git` 或 `git@github.com:cxin21/Lysmor.git`）。
- **DSH（DeepSeek Harness）桌面/网页宿主**：插件运行在 DSH profile 中，依赖由宿主提供（`@deepseek-ai/cordis`、`@deepseek-ai/dsh-tools`、`@deepseek-ai/dsh-skill`）。
- 可选：**ffmpeg**（旧视频功能）、**Ollama**（本地视觉/向量模型，旧参考栈用）、声纹侧车依赖 `onnxruntime librosa soundfile`。

验证命令：
```powershell
python --version
node --version
git --version
```

## 2. 获取代码与安装 Python 依赖

```powershell
git clone https://github.com/cxin21/Lysmor.git
cd Lysmor
# 如使用本次升级分支（示例；合并到主干后可用默认分支）
# git checkout fix/minimal-verify-repairs
python -m pip install -r requirements.txt
# 可选：旧视频/语音/声纹相关依赖
# python -m pip install -r requirements-optional.txt
python preflight.py
```

根目录旧参考栈（可选）按 [配置清单](setup-checklist.md) 使用：`一键配置.cmd`（或 `python configure.py`）完成配置后，`打开入口.cmd` 启动。DSH 插件形态**不需要**启动旧 Web 栈也能使用；两者共用 `runtime/fish_runtime` 与 `data/`。

## 3. 构建并安装 DSH 插件

### 3.1 构建

```powershell
cd dsh-plugin/lysmor-companion
node build.mjs
```

- `node build.mjs` 只把 `src/` 复制到 `lib/`，不做语法检查/打包；改完 `src/` 后必须重建并提交 `lib/`。
- CI 会检查 `node build.mjs` 后 `lib/` 无漂移（含未跟踪的 `lib` 文件），不要只手改 `lib/`。

### 3.2 安装进 DSH profile（推荐方式）

1. 先完成上面的 `node build.mjs`，确认 `dsh-plugin/lysmor-companion/package.json` 存在且 `main` 指向 `lib/index.js`。
2. 打开 DSH 的 **Plugins / 插件管理 → Add plugin（添加本地插件）**，选择绝对路径 `D:\...\Lysmor\dsh-plugin\lysmor-companion`；或在宿主允许时用 `plugin_manager` 的 `install_bundle`，`target` 填该绝对路径。
3. 重启或按宿主提示重载 DSH，使新 bundle 生效。
4. 不要手工改 profile 的 `package.json`、`cordis.patch.yml` 或在 profile 目录运行 `pnpm`；让宿主插件管理器完成安装。

> 开发机说明：本机 `~/.dsh/profiles/{desktop,web}/node_modules/dsh-lysmor-companion` 目前是指向插件目录的符号链接，便于改 `src/` 后 `node build.mjs` 立即重载；新机优先使用插件管理器安装，避免链接路径/权限问题。

### 3.3 插件配置位置

插件本机配置：`~/.dsh/lysmor-companion/config.json`（即 `C:\Users\<用户名>\.dsh\lysmor-companion\config.json`）。
可用环境变量 `LYSMOR_COMPANION_DIR` 重定向配置/状态目录（测试隔离用；线上不设）。

最小关键配置示例（**不要**把真实 Key 提交到 Git；`<...>` 换成你的值）：
```json
{
  "schemaVersion": 4,
  "model": { "mode": "dsh", "provider": "<DSH provider>", "model": "<支持视觉/对话的模型>" },
  "bridge": {
    "port": 8791,
    "fishRuntimeDir": "C:/Users/<用户名>/Lysmor/runtime/fish_runtime"
  },
  "voice": {
    "enabled": true,
    "provider": "mimo",
    "apiKey": "<你的 MiMo API Key，绝不提交>",
    "baseUrl": "https://token-plan-cn.xiaomimimo.com/v1",
    "tokenPlanCluster": "cn",
    "tts": {
      "mode": "design",
      "format": "mp3",
      "stream": true,
      "presetVoice": "冰糖",
      "streamVoice": "冰糖",
      "streamStyle": ""
    },
    "design": { "prompt": "" }
  }
}
```

- `bridge.fishRuntimeDir` **必须改成新机仓库的绝对路径**（当前默认值含开发机路径 `D:/DSH-PLUGIN/Lysmor/...`，新机路径不同会导致鱼脑/记忆工具找不到文件）。
- `model.provider/model` 在 DSH 插件「配置 · 模型」里选择；`llm_config.json` 由插件「写入鱼脑」动作重写为当前 DSH 本地代理地址与端口，不要依赖仓库里旧机器的端口（如 `54107`）。
- 其余字段缺省由 `src/config.js` 的 `DEFAULTS` 自动合并；建议通过插件配置 UI 或完整 JSON 修改，不要删掉未知字段。

## 4. MiMo 语音 / 自定义音色设置

文档参考：[MiMo 语音合成 v2.5](https://mimo.mi.com/docs/zh-CN/quick-start/usage-guide/audio/speech-synthesis-v2.5)。

### 4.1 填 Key 与选对接口地址

在 DSH 插件「配置 · 语音」填 MiMo API Key（写入 `voice.apiKey`），或设置环境变量 `MIMO_API_KEY` / `LYSMOR_VOICE_API_KEY`（配置里的 Key 优先）。**Key 只保存在本机，不要写进仓库、截图或聊天。**

| Key 类型 | 前缀 | 接口地址 | 说明 |
| --- | --- | --- | --- |
| Token Plan 订阅 | `tp-` / `ttp-` | 集群 `cn`: `https://token-plan-cn.xiaomimimo.com/v1`；`sgp`: `https://token-plan-sgp.xiaomimimo.com/v1`；`ams`: `https://token-plan-ams.xiaomimimo.com/v1` | 用 `voice.tokenPlanCluster` 选 `cn/sgp/ams`；`voice.baseUrl` 写错时 `effectiveBaseUrl()` 会按 Key 类型自动纠正 |
| 按量付费 | `sk-` | `https://api.xiaomimimo.com/v1` | 与 Token Plan 地址不通用，混用会 401 |

### 4.2 音色模式（三选一，默认 `design` 自定义音色）

| `voice.tts.mode` | 模型 | 关键配置 | 用途 |
| --- | --- | --- | --- |
| `design`（默认） | `mimo-v2.5-tts-voicedesign` | `voice.design.prompt`（留空使用内置 136 字「小满」音色描述）；`voice.tts.format` 非流式默认 `mp3` | 用文字描述定制她的专属女声（不需要真人样本） |
| `preset` | `mimo-v2.5-tts` | `voice.tts.presetVoice` / `streamVoice`（如 `冰糖`、`茉莉`、`苏打`、`白桦`、`Mia`、`Chloe`、`Milo`、`Dean`） | 预置女声；流式可多分块增量返回；也作为 design 流式明确不支持时的有限降级 |
| `clone` | `mimo-v2.5-tts-voiceclone` | `voice.tts.cloneRef` | 参考音频复刻；只接受 `data:audio/(mpeg|mp3|wav);base64,...`（≤10MB）或插件状态目录内的 mp3/wav 本地文件（≤10MB，目录外路径拒绝） |

情绪与语气：
- 会话内情绪由 `lysmor_voice action=emotion`、`lysmor_live2d op=emotion` 或通话自动情绪兜底设置，进入之后 `/voice/queue` 与 `/voice/stream` 的 TTS 请求；支持 `gentle/happy/excited/sad/angry/shy/surprised/thinking/sleepy/love` 及中文别名。
- 请求会把情绪演绎指令追加到 `user` 消息（design 模式同时保留音色描述），不是伪造未验证参数。`voice.tts.styleTag` / `voice.tts.emotion` 可在配置中设默认风格。
- `voice.tts.stream: true` 时语音对话走流式（PCM16 24kHz 单声道 SSE，`format` 非流式用 mp3）。

### 4.3 真实实测口径（2026-12-19 本机用真实 Key 验证）

- `design` 非流式：`ok:true`，`mimo-v2.5-tts-voicedesign`，39,768 字节 MP3 / 约 1.9s，音频头 `fff384c4`。
- `design` 流式：`ok:true`、无降级；短句/长句均收到 1 个 SSE `delta.audio` 分块（约 1.2s / 4.5s）——**上游 voicedesign 按整句返回，不是逐帧多块**；对话层仍按句拆分并发请求，首句返回即可先播。
- `preset` 流式：`mimo-v2.5-tts` 实测 **15 个分块**，首块 665ms，证明 SSE 分块解析链路正常。
- 真实 TTS→ASR 回传：合成「你好，我是小满。」得到 15,696B MP3 → ASR `ok:true`（识别「你好，我是小马。」，近音字差异）。
- 未做长文本压力/计费评估；上游明确 400/422 不支持时的 fallback 逻辑由 stub 测试覆盖。

### 4.4 自检

在 DSH 会话让工具执行 `lysmor_voice`：`action=status` 查看 `keyConfigured=true`、`keyKind`、`baseUrl`、`tts.mode/model`；再 `action=speak` 或让通话说一句验证真实出声。也可在仓库执行：
```powershell
node --input-type=module -e "import { loadConfig } from './src/config.js'; import { voiceStatus } from './src/voice.js'; const s=voiceStatus(loadConfig()); console.log(JSON.stringify({enabled:s.enabled,keyConfigured:s.keyConfigured,keyKind:s.keyKind,baseUrl:s.baseUrl,tts:s.tts,blockers:s.blockers},null,2))"
```
（在 `dsh-plugin/lysmor-companion` 目录运行；不要把带 Key 的完整配置打印出来。）

## 5. Live2D 形象下载与控制

### 5.1 公开仓库自带回退形象

仓库自带 `assets/live2d/model/c_0120`（鲸鱼娘，CC BY-NC-SA 4.0，非商业；见 [assets/live2d/NOTICE.md](../dsh-plugin/lysmor-companion/assets/live2d/NOTICE.md)）。没有下载临时形象或加载失败时会回退到它。

### 5.2 临时测试形象 DeepSeek娘 Live2D v4z7 下载地址

完整模型**不提交、不打包、不对外分发**；需要时在新机本地执行下载脚本，从原仓库 Release 拉取运行时文件：

```powershell
cd dsh-plugin/lysmor-companion
node scripts/fetch-test-avatar.mjs
# 已有 Release ZIP 时可复用本地包（仍会校验 SHA-256；适合离线/反复安装）：
# node scripts/fetch-test-avatar.mjs --local-zip D:\path\DeepSeekNiang-v4z7.zip
# 需要强制重装校验时：
# node scripts/fetch-test-avatar.mjs --force
```

脚本下载地址与版本（`scripts/fetch-test-avatar.mjs`）：
- 上游仓库：`https://github.com/jingshendegege/deepseek-niang-live2d`
- Release 页面：`https://github.com/jingshendegege/deepseek-niang-live2d/releases/tag/v4z7`
- 发布 ZIP（约 394MB）：`https://github.com/jingshendegege/deepseek-niang-live2d/releases/download/v4z7/DeepSeekNiang-v4z7.zip`
  - 固定 SHA-256：`362ca95dd61066b452bb083021d4af5ea38f921869299c91cf6d8a0add3c85e8`；上游同目录另有 `.sha256` 文件。
- 脚本只解压运行时子集，跳过 `.cmo3` / `.can3` / `Cubism/` 等 Cubism 工程大文件；解压后落盘约 195MB，包括：
  - `model.moc3`（167,973,824 字节；固定 SHA-256 `e903e8a0193927578ac952b33d33f69491a135d1dda802af034e9cdb08d1735cc`）；
  - `model.cdi3.json`、`physics3.json`；
  - `textures/texture_00.png` … `texture_13.png`（14 页 4096 贴图，约 18.5MB）；
  - `motions/*.motion3.json`（13 个 motion 组：`idle`、`Upper Blink`、`Upper Nod`、`Upper Shake`、`Upper TailSwing`、`Upper Shy`、`Upper Wave`、`Upper HeadTilt`、`Upper Cheer`、`Upper Sway`、`招手`、`捧饭碗待机`、`加油`）；
  - `expressions/*.exp3.json`（38 个表情，含脸红/笑眼/爱心眼/生气/猫嘴/饰品与手势；清单保留中文 `Label`）。
- 落盘目录：`assets/live2d/model/deepseek-niang/`；脚本在本地生成适配的 `model.model3.json`（表达式 `Name` 归一为 ASCII canonical、`Idle` 组归一为 `idle`、重排贴图/动作路径，保留中文 `Label` 与 `LipSync=ParamMouthOpenY`）。
- 脚本幂等：`model.moc3` 已存在且哈希匹配时直接 skip；`--force` 重新下载/重装；校验失败不会覆盖成静默坏文件。

许可提醒（完整见 [NOTICE.md](../dsh-plugin/lysmor-companion/assets/live2d/NOTICE.md)）：
- **DeepSeek娘 Live2D 皮套 v4z7**：Live2D 皮套制作 **donkyi**（`https://github.com/jingshendegege/deepseek-niang-live2d`）；人设 **@ZipZipPipe**；原型角色 **“溟月” @上善无形**；模型与美术按 **CC BY-NC-SA 4.0** 发布。允许修改/再创作，但**必须署名、注明是否修改、不得商用、再创作须沿用同一许可**；商业代言/广告/企业宣传/付费商品/商业素材须事先联系作者。本项目与 DeepSeek 公司及相关 AI 公司无关。本插件仅做了运行时清单适配（见上），未修改上游美术/moc3/动作。
- `c_0120`（随包回退）：CC BY-NC-SA 4.0（非商业，再分发/修改须署名并以相同方式共享）；Live2D Cubism Core 为 Live2D Inc. 专有可再分发许可；PIXI.js / pixi-live2d-display 为 MIT。
- 不要执行 `git add -f` 把 `assets/live2d/model/deepseek-niang/` 加进仓库；不要绕过 `scripts/fetch-test-avatar.mjs` 的校验；不得二次销售或擅自重新分发完整模型；如需商用/公开再分发，请先取得授权或替换为自有/可商用模型。

### 5.3 控制面与小窗相机设计

- 设计依据见 [Live2D 小窗取景器与 LLM 导演控制设计](design-live2d-camera-2026-12-19.md)：弹窗小空间是相机取景框，默认 `bust` 只显示模型画布上部约 58%（上半身近景，五官可辨）；需要看全身/特写由 LLM 显式切 `full`/`face`。
- 工具 `lysmor_live2d` 支持：`op=list` 查动作表/情绪表/当前模型真实 motion 组与表达式（canonical 名 + 中文 label）/参数/相机与站位范围；`op=emotion`（10 种情绪，联动朗读语气与表情）；`op=expression`（支持 canonical 名、中文 label、文件名 stem）；`op=perform`（1..8 步编排，可把 camera/stage 与动作/情绪组合）；`op=camera`（`preset=face/bust/half/full`、`zoom 0.6..2.2`、`x/y -1..1` 镜头偏移）；`op=stage`（`x/y -1..1` 在框内移动、`scale 0.6..1.6` 相对大小）；`op=action`（语义预设或当前模型 motion 组名）/`motion`/`params`/`look`/`reset`。
- `op=reset` 清掉表演覆盖（参数/表情/动作/视线）并把相机/站位复位到默认 `bust`。默认镜头保持稳定，只在情绪表达/叙事需要时推近、换角度或让角色在框内走近/退后/探边角。
- 通话控制会话每轮至少调用一次 Live2D 工具（提示词要求 + 轮末自动情绪兜底）；口型由播放中的 TTS 电平驱动 `ParamMouthOpenY`；表情由 `live2dApplyExpression` 执行。
- 自检：`node scripts/fetch-test-avatar.mjs` 输出 skip 或安装完成；`git check-ignore -v assets/live2d/model/deepseek-niang/model.model3.json` 应命中 `.gitignore`；`npm pack --dry-run --ignore-scripts --json` 文件清单应无 `deepseek-niang`。
- 本机真实 Chrome headless 实测（252×236，与全局弹窗 scene 同尺寸；取景函数从 `src/client.js` 原样提取）：`bust` 覆盖率 0.331/包围盒 0.75×0.96，`face` 0.477/0.97×0.96，`full` 0.143/0.48×0.88，`zoom=1.6` 0.469/0.96×0.95；`stage(0.6,-0.3,1.1)` 质心相对 `bust` 右移 56.4px/上移 13.2px，`camera(0.8,0.3)` 左移 57.6px/上移 11.4px；截图在本地 `.out/live2d-verify/`。
- 新机仍需实际打开 DSH 弹窗确认显示、镜头、表情与口型观感；本仓库自动化测试覆盖协议/计算/加载链路，不等同于所有设备的观感验收。

## 6. 启动与验收清单

1. `cd dsh-plugin/lysmor-companion && node build.mjs` 成功，`lib/` 与 `src/` 一致。
2. DSH 重启/重载后插件出现在 Plugins；会话中 `lysmor_health` 可用。
3. `~/.dsh/lysmor-companion/config.json` 中 `bridge.fishRuntimeDir` 指向新机 `runtime/fish_runtime`；「配置 · 模型」选择可用 DSH 模型并执行「写入鱼脑」。
4. `lysmor_voice action=status`：`enabled=true`、`keyConfigured=true`、`blockers=[]`；通话/工具真实合成有音频。
5. Live2D 临时形象按第 5 节下载成功；无模型时确认回退 `c_0120` 或 SVG 占位提示，不伪造加载。
6. 长期记忆：`runtime/fish_runtime` 与 `data/livingmemory/livingmemory.db` 可读写；新机默认空库，需保留旧记忆时从旧机备份恢复 `data/` 与必要 `~/.dsh/lysmor-companion/` 数据。
7. 可选旧栈：`打开入口.cmd` 后访问 Hub（默认 `http://127.0.0.1:8009/`）。

## 7. 数据迁移、备份与密钥安全

- 迁移：备份旧机 `data/`（长期记忆、社交、状态）、`~/.dsh/lysmor-companion/`（配置、会话状态、voice-out 等）；`runtime/fish_runtime/llm_config.json` 不要跨机直接沿用端口，在新机用插件「写入鱼脑」重写。
- 不要提交/上传：`~/.dsh/lysmor-companion/config.json`（含 MiMo/其他 Key）、`config.json.bak*`、`data/`、`code/lab/voice/models/`、`code/lab/voice/people/`、`assets/live2d/model/deepseek-niang/`。
- 推送前自查：
```powershell
git status --short
git diff --cached --stat
# 检查仓库不包含本机 API Key（不要把 Key 写进命令历史/文档）
git grep -n -E 'tp-[A-Za-z0-9]{20,}|sk-[A-Za-z0-9]{20,}' -- . 2>$null
```

## 8. 常见问题

| 现象 | 处理 |
| --- | --- |
| 插件没加载 | 确认先执行 `node build.mjs`；通过 DSH 插件管理器安装本地目录并重启/重载；检查 profile 是否指向正确插件路径 |
| MiMo 401/403 | 核对 Key 类型与接口：`tp-/ttp-` 走 `token-plan-*`，`sk-` 走 `api.xiaomimimo.com`；Token Plan 核对集群 `cn/sgp/ams`；不要混用 |
| 语音无输出 | `lysmor_voice action=status` 看 `blockers`；确认 `voice.enabled=true`、`autoSpeak`、会话处于语音/视频通话或触发自动朗读的条件；检查 `voice-out/` 写权限 |
| design 首句慢/无逐帧流式 | 上游 `voicedesign` 实测按整句单块返回（见 4.3）；可缩短首句或切换 `preset` 获得多块增量，或等待上游支持 |
| 找不到 `livingmemory.db`/鱼脑 | 检查 `bridge.fishRuntimeDir` 是否为新机绝对路径；运行 `python preflight.py`；确认 `data/` 已迁移或允许新建 |
| 模型加载失败/404 | 在插件目录执行 `node scripts/fetch-test-avatar.mjs`；检查 SHA-256 校验与许可；缺模型时回退 `c_0120` 属正常降级，不应伪造成功 |
| 打包出现 deepseek-niang | 检查 `package.json` `files` 排除与 `.npmignore`；**不要**把本地模型强制提交进仓库 |
| 旧参考栈缺依赖 | `python -m pip install -r requirements.txt`（及可选 `requirements-optional.txt`）；按 [model-requirements.md](model-requirements.md) / [setup-checklist.md](setup-checklist.md) 检查 |

## 9. 相关文档

- [根 README](../README.md)
- [配置清单](setup-checklist.md)
- [模型需求](model-requirements.md)
- [DSH 插件 README](../dsh-plugin/lysmor-companion/README.md)
- [Live2D 许可与署名](../dsh-plugin/lysmor-companion/assets/live2d/NOTICE.md)
- [2026-12-19 升级与真实 MiMo 验证记录](2026-12-19-lysmor-companion-upgrade-notes.md)
