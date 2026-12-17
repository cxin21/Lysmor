# Live2D 形象与 LLM 控制

形象层归 DSH 插件所有：弹窗里的 Live2D 模型、运行时、命令队列都在 `dsh-plugin/lysmor-companion` 内，不依赖旧桌宠模块或独立服务。

## 组成

- 模型与运行时：`assets/live2d/model/c_0120.model3.json` + `assets/live2d/lib/*`（来源/许可见 `assets/live2d/NOTICE.md`）。
- 宿主侧：`src/live2d.js`（动作表 / 命令归一 / 有界队列），`src/index.js` 注册路由与工具。
- 客户端：`src/client.js` 的 `Live2DView` 加载模型后每 800ms 轮询 `/__lysmor-companion/live2d/actions?since=<seq>`，取到新命令即执行。

## 取景：为什么按画布尺寸而不是 bounds

模型有两套尺寸，含义不同（`InternalModel.ts` 注释为据）：

- `internalModel.width/height`：模型画布的固有尺寸，恒定（本模型 4068×4068）；
- `model.width/height`：PIXI 的当前 bounds，**随动作/姿势变化**。

用会变化的 bounds 算缩放，会在动作换姿后把模型推出画布；因此 `fit()` 固定用画布尺寸 + 14% 余量：

```js
const iw = model.internalModel.width, ih = model.internalModel.height
const sc = Math.min(W / iw, H / ih) * 0.86
model.anchor.set(0.5, 0.5)          // pivot 由 onAnchorChange 按 internalModel 尺寸算，与 iw/ih 同源
model.scale.set(sc)
model.position.set(W / 2, H * 0.47) // 略偏上，给底部说明文字让位
```

实测（242×210 舞台、DPR 1.8）：画布顶 8.4px、底 189px；渲染内容头顶留白 25.6px，首次挂载与销毁重建后数值一致。

## 生命周期：常驻挂载，隐藏不卸载

`HerPopup` 在「她」接入本会话后即挂载；弹窗关闭只是把容器设为 `visibility:hidden` + `pointer-events:none`，`HerStage` 与 `Live2DView` 不卸载：

```js
var style = { ..., display: 'flex', visibility: open ? 'visible' : 'hidden', pointerEvents: open ? 'auto' : 'none' }
```

这样 LLM 的 `lysmor_live2d` 命令在弹窗收起时也能执行（形象持续轮询）；`Live2DView` 的 effect 在挂载时测量容器、建 `PIXI.Application`、加载模型并 `fit()`；`ResizeObserver` 跟随容器尺寸变化调 `renderer.resize()` + 重算 `fit()`。弹窗开关不再销毁/重建模型，也不会出现二次打开取景偏移。

## 弹窗位置与通话固定

- 拖拽模型区域：移动整个弹窗（只改 `HER_UI.drag` 位移），模型相对弹窗固定，不跟着被拖走；单击仍是戳一戳、双击仍是视频通话。
- 弹窗关闭 / 收起 / 悬停离开自动收起：清空 `HER_UI.drag`，下次打开回到初始锚点（输入坞「她」按钮上方）。
- 语音/视频通话期间（`herCallOn()`）：弹窗固定打开，悬停离开不收起，标题栏不显示收起按钮；通话条显示相位与时长。

## 命令（LLM 侧）

工具 `lysmor_live2d` 只认 `op`：

| op | 作用 | 关键参数 |
|---|---|---|
| `list` | 查动作、motion 组、模型全部可写参数（含中文名与范围） | — |
| `action` | 语义动作（模型 motion 或内置预设，接受中文） | `action` |
| `motion` | 指定 motion 组与下标 | `group` `index` `priority` |
| `params` | 直写任意 Cubism 参数 | `params` `durationMs` `easing` `hold` |
| `look` | 视线与头部朝向 | `x` `y`（-1..1）或 `follow` |
| `reset` | 清掉常驻覆盖与在播动画，交还给动作 | — |

`params` 示例：`{ op: 'params', params: { ParamAngleX: 18, ParamEyeLOpen: 0.35 }, durationMs: 400, easing: 'easeOut' }`；带 `hold: true` 时常驻到下一次 `reset`。

`op=list` 的 `params` 来自 `assets/live2d/model/c_0120.cdi3.json`（247 个参数，带 `id/name/group`）；范围（`min/max/def`）由形象加载后 POST 上报，未打开弹窗时只给名字，`paramsHaveRange=false` 如实标注。

## 客户端执行顺序

单个 `beforeModelUpdate` 钩子内按优先级写值，后写覆盖先写：

1. 预设关键帧采样（语义动作里的 preset）；
2. `hold` 常驻参数；
3. 在播参数动画（按 `durationMs` + `easing` 线性/缓动插值）；
4. `look`（写 `ParamAngleX/Y` 与 `ParamEyeBallX/Y`，`follow` 时用鼠标在舞台内的归一化坐标）。

## 路由（同源）

- `GET /__lysmor-companion/live2d/actions?since=<seq>` → `{ ok, latest, items }`；不带 `since` 只回 `latest`（新打开的形象不补播历史命令）。
- `POST /__lysmor-companion/live2d/action` body 为命令对象 → 入队；非法命令 400（带原因），非 POST 405。
- `POST /__lysmor-companion/live2d/meta` body `{ params: [{ id, min, max, def }] }` → 记录形象上报的参数范围；`GET` 回当前目录与已上报范围（诊断用）。

三个 exact 路由都注册在 `/__lysmor-companion/live2d` prefix 静态资源路由之前，避免被静态处理器吞掉。

## 队列语义

- 进程内内存队列：默认 TTL 120s、容量 100 条，`seq` 单调递增不因裁剪回退；
- 形象首次轮询从 `since=0` 取（快照 TTL 内的命令，避免刚下发就丢）；之后按游标增量；
- 5s 内到达的新命令会把收起的弹窗自动打开一次，让用户看见她在动；超过 5s 的旧命令只执行不弹窗；
- 工具返回 `clientConnected`（前端 ≤5s 内轮询过为 true）；`op=list` 同样带该字段，用来如实告知 LLM 形象是否在线；
- 刷新/重载插件后队列清空（无持久化）。

## 验证

- `tests/live2d.test.mjs`：动作表与 model3.json motion 组一致性、`normalizeAction` 归一、`normalizeCommand` 的 params/motion/look/reset 边界、队列语义、客户端命令链路与参数引擎存在性；
- `tests/live2d-runtime.test.mjs`：真 `apply()` 后路由顺序、入队/轮询/游标、`op=list` 含 motion 组与 247 参数、非法命令 400 不入队、meta 范围回读；
- `node build.mjs && node tests/index.js`。
