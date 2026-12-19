# Live2D 小窗取景器与 LLM 导演控制设计（第一性原理）
> **文档状态：canonical（当前有效设计/规范）** · 导航见 [DESIGN-INDEX.md](DESIGN-INDEX.md)；已实现基线 79c7201；验收见 §6 与插件 README 2026-12-19 追加/审计修正节

> 日期：2026-12-19  
> 范围：DSH 插件 `dsh-plugin/lysmor-companion` 的 Live2D 形象（会话弹窗 / 全局弹窗 / 视频窗共用单例舞台）。

## 1. 第一性原理：先把三个东西分开

弹窗里的小空间只有约 244×236（全局弹窗 252×236）个 CSS 像素；如果按整张模型画布等比缩小，全身人物在框里只占几十像素头高，必然看不清。问题不在“弹窗不够大”，而在把**完整角色素材**当成了**视口内容**。

把它拆成电影拍摄的三层：

| 层 | 物理类比 | 控制者 | 不控制什么 |
| --- | --- | --- | --- |
| **相机（camera）** | 取景框 + 镜头焦段 + 镜头平移 | LLM 用 `op=camera` 下发 | 不直接改 Cubism 骨骼参数，不写任意矩阵 |
| **演员站位（stage）** | 角色在取景空间内走到哪、远近大小 | LLM 用 `op=stage` 下发 | 不越过视口边界、不突破缩放上下限 |
| **表演（performance）** | 动作、表情、情绪、口型、视线 | LLM 用 `emotion/action/motion/expression/perform/look/params`；口型由语音电平驱动 | 不依赖某个固定模型的私有动作表 |

视口是硬边界：画布 `overflow:hidden`，模型可以大于视口、被裁剪、从边角进入/离开画面；这正是一个摄像头取景框，而不是把模型缩到框里。

## 2. 默认取景：先保证“看得清”，再允许“看全身”

默认相机 preset=`bust`（上半身近景，显示模型画布上部约 58% 的高度，头顶留 2% 余量），而不是 `full`。各档位用**模型内部画布高度**的可见比例定义（不依赖某个模型像素尺寸）：

| preset | 可见画布高度比例 | 顶部留白 | 观感 |
| --- | --- | --- | --- |
| `face` | 0.36 | 1% | 脸部/表情特写，适合看清眼神与嘴型 |
| `bust`（默认） | 0.58 | 2% | 头肩/上半身，小窗内五官清晰 |
| `half` | 0.82 | 2% | 半身到大腿，留给手部/尾巴动作 |
| `full` | 1.10 | 4% | 全身带边距，只在 LLM 显式选择时展示 |

镜头缩放 `zoom`（0.6..2.2，默认 1）是在 preset 基础上的倍率；角色站位 `scale`（0.6..1.6，默认 1）是演员自己的相对大小。两者相乘得到最终缩放，允许“镜头拉近 + 角色站远一点”组合，但都被夹在安全范围内，避免模型完全出画或变成看不清的小点。

## 3. 有界的导演语言（工具协议）

现有 `lysmor_live2d` 增加两个 op，并保持原有表演类 op 不变：

- `op=camera`：`preset`（`face|bust|half|full`）、`zoom`（0.6..2.2）、`x`/`y`（镜头瞄准偏移 -1..1，正 x=镜头向右看/主体左移，正 y=镜头向下看/主体上移）。未传字段保持当前值，至少传一个；支持放进 `perform.steps` 与动作一起编排。
- `op=stage`：`x`（-1=画面左，1=画面右）、`y`（-1=画面上，1=画面下）、`scale`（0.6..1.6）。未传字段保持当前值，至少传一个；让角色在小窗里走近、退后、探出角落、左右移动。
- `op=reset`：清掉表演覆盖（参数/表情/动作/视线），同时相机回到 `bust/1/0/0`、站位回 `0/0/1`，回到安全默认近景。
- 服务端只做归一化/夹紧/队列，客户端在单例舞台上应用；相机与站位状态属于舞台而不是某一个弹窗实例，切换会话/overlay 重挂后保持一致。

坐标变换（客户端 `live2dStageFit`）：
```
基础缩放 = 视口高 / (模型内部高 × 当前preset可见高度比例)
最终缩放 = 基础缩放 × camera.zoom × stage.scale
x 位置 = 视口宽/2 + stage.x×0.42W − camera.x×0.32W
y 位置 = preset.top×H + 模型显示高/2 + stage.y×0.36H − camera.y×0.28H
```
所有位移都是视口尺寸的比例，不依赖设备像素；窗口 ResizeObserver 触发后按新 W/H 重算，镜头与站位保持。

## 4. 大模型如何当导演（提示词与可发现性）

- `op=list` 返回：当前模型真实 `motionGroups`、每个 motion 组条数、表达式（canonical name + 中文 label）、动作/预设/情绪表，以及 `cameraPresets`、`cameraDefaults`、`stageDefaults` 与 ranges。LLM 不需要猜某个模型的私有名字。
- 模型动作不再写死：`action` 既支持语义动作（nod/smile 等参数预设），也接受当前模型 `motionGroups` 的真实组名（大小写不敏感，如 `idle`、`Upper Wave`、`招手`）；`motion` 接受 Unicode/空格组名并归一到真实组名。表达式接受 canonical 名、中文 label 或文件名 stem，统一映射到模型声明的 Name。
- 通话控制会话提示词：每轮至少一次表演调用；在普通弹窗里默认用 `bust`，需要强调情绪时用 `op=camera preset=face` 或 `zoom` 推近；角色想凑近用户/躲到角落/从旁边探头时用 `op=stage`；需要离开画面边缘/入画时用 `perform` 组合 `stage` + 动作，例如 `perform steps=[{op:'stage',x:-0.7,y:0.05,delayMs:0},{op:'emotion',emotion:'shy',delayMs:200},{op:'stage',x:-0.25,delayMs:900}]`。不要每轮都换焦段，保持镜头稳定，只在叙事需要时切换。

## 5. 模型替换：为什么换 DeepSeek 娘 Live2D v4z7

- 现状：临时形象 DeepSeek-chan（大肥鱼）在小窗里偏小、观感不符合预期；换成 **DeepSeek娘 Live2D 皮套 v4z7**（作者 donkyi 绑定制作；人设 @ZipZipPipe；原型“溟月” @上善无形）。
- 优点：14 页 4096 贴图（18.5MB）+ 167MB 高精度 moc3、38 个表情（含脸红/笑眼/爱心眼/生气/猫嘴/手势/饰品）、专门的上半身待机与动作组（`upperIdle`/`upperWave`/`upperShy`/`upperNod`/`upperCheer` 等）——正好服务“小窗上半身相机”的设计。
- 许可：模型与美术 **CC BY-NC-SA 4.0**，仅本地临时测试、不进入 Git/npm 包，不商用；再分发/修改须署名、注明修改、相同许可。运行时文件由 `scripts/fetch-test-avatar.mjs` 从原仓库 Release `v4z7` 下载（校验 SHA-256），在本地生成适配的 `model.model3.json`（把表达式 `Name` 归一为 ASCII canonical、保留中文 `Label`；把 `Idle` 组归一为 `idle`）。
- 回退：目录不存在/校验失败/加载失败时仍回退仓库自带 `c_0120`；不伪造加载成功。

## 6. 验收结果（实测）

### 6.1 自动测试与构建

- `node build.mjs`：成功（`lib/` 与 `src/` 同步，提交后 `git diff --exit-code -- lib` 为 0）。
- `node --test tests/`：**1121 tests / 1120 pass / 0 fail / 1 skipped**。
- `py -3 -m unittest discover -s tests -q`：**564 OK**；`-s tests_py -q`：**35 OK**。
- `npm pack --dry-run --ignore-scripts --json`：**123 files；`deepseek-niang` / `deepseek-chan` / `deepseek` / `model.moc3` 命中均为 0**。
- `scripts/fetch-test-avatar.mjs --local-zip ...`：ZIP SHA-256 通过，解压 74 个运行时文件、13 个 motion 组、38 个表情；二次执行按 moc3 SHA-256 幂等 skip。

### 6.2 真实 Chrome headless 渲染（252×236，全局弹窗 scene 尺寸）

用真实 Chrome headless 加载插件自带 Live2D 运行时与本地 DeepSeek娘 v4z7 模型，并执行从 `src/client.js` 原样提取的 `live2dStageFit` 与 `live2dApplyExpression`。背景为 #eef4ff，统计非背景像素（RGB 与背景差值 >30）覆盖率、包围盒与质心：

| 状态 | 指令/参数 | scale 属性 | 非背景覆盖率 | 包围盒占比 | 质心 |
| --- | --- | --- | --- | --- | --- |
| 默认近景 | `bust` | 0.1325 | 0.331 | 0.75×0.96 | (124.4, 135.4) |
| 特写 | `camera preset=face` | 0.2134 | 0.477 | 0.97×0.96 | (123.5, 147.3) |
| 全身 | `camera preset=full` | 0.0698 | 0.143 | 0.48×0.88 | (128.9, 106.3) |
| 推近 | `camera zoom=1.6` | 0.2119 | 0.469 | 0.96×0.95 | (123.4, 148.0) |
| 角色右上方走近 | `stage x=0.6,y=-0.3,scale=1.1` | 0.1457 | 0.363 | 0.66×1.00 | (180.8, 122.2) |
| 镜头向右下看 | `camera x=0.8,y=0.3` | 0.1325 | 0.330 | 0.65×1.00 | (66.8, 124.0) |

结论：默认 `bust` 下角色占据 75%×96% 视口（相比 `full` 的 48%×88% 明显更清楚，覆盖率 0.331 vs 0.143）；`face` 与 `zoom=1.6` 进一步推近；`stage` 右上方移动使质心右移 56.4px、上移 13.2px；`camera` 正向平移使主体左移 57.6px、上移 11.4px，符合“镜头移动方向与主体移动方向相反”的相机语义；`live2dApplyExpression(model, "smile")` 返回 true。截图保存于本地忽略目录 `.out/live2d-verify/`（`bust.png`、`face.png`、`full.png`、`zoom16.png`、`stageRightUp.png`、`camPanRightDown.png`）。

### 6.3 未覆盖 / 诚实边界

- 未重启或重载当前运行中的 DSH 桌面宿主，未在真实 DSH 浮窗中手动点击与目视确认；同构 252×236 真实模型渲染不等于宿主完整挂载后的主观观感验收。
- 未在带真实摄像头/麦克风的完整通话流程里重新验收口型、视频窗与弹窗优先级；这些链路由既有测试覆盖，但本轮没有真机重跑。
- 仅本地临时模型可用；公开仓库回退 `c_0120` 保留，CI/新机不下载 394MB 模型也可运行。
