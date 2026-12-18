# Live2D 素材与运行时许可 / License for Live2D assets

本目录让 DSH 插件（dsh-lysmor-companion）在没有视频服务的情况下也能显示她的 Live2D 形象。

## 模型 / Model

- 来源：https://github.com/Andersen216/dsh-whale-girl-live2d `assets/model/**`（c_0120，鲸鱼娘）
- 许可：**CC BY-NC-SA 4.0**（署名 — 非商业性使用 — 相同方式共享）
- 版权：上善无形 / ZipZipPipe / 氵六青（逐项见上游 `AUTHORS.md` / `PROVENANCE.md`）
- 约束：**不得商用**；再分发/修改需保留署名并以相同方式共享。本项目自用、非商业。
- 上游代码为 MIT（Copyright © 2026 Andersen216）；MIT 只覆盖代码，不覆盖本条美术素材。

## 运行时 / Runtime

- Live2D Cubism Core（`lib/live2dcubismcore.min.js`）：Live2D Inc. 专有许可（Redistributable Code）
- PIXI.js 6.5.10（`lib/pixi.min.js`）：MIT
- pixi-live2d-display 0.4.0（`lib/index.min.js` + `lib/cubism4.min.js`）：MIT

## 备注 / Notes

- 这是一份**临时占位**形象：公开仓库/包只含上游授权明确的鲸鱼娘 c_0120 作为回退；本地临时测试形象 DeepSeek-chan（大肥鱼）不随公开仓库提交或打包分发（见下节）。
- 缺模型或缺运行时，插件的悬浮弹窗会如实说明原因并退回原生 SVG 形象（不伪造模型）。

## 临时测试形象：DeepSeek-chan（大肥鱼）

- 来源：https://github.com/noire113-dev/deepseek-chan-plugin-for-dsh-with-KR `assets/model/**`（该仓库为 DeepSeek-chan 的 DSH 移植；模型原始出处为 https://github.com/YJackie-Li/DeepSeek-chan ，原画及拆分：神宫凉子；Live2D 建模：霓虹猫_NeonNeko）。
- 许可与原作者须知：上游仓库代码为 MIT（Copyright © 2026 DeepSeek짱 contributors），但 **模型美术仍适用原作者的自定义使用须知**：允许个人学习/直播/展示与个人二创（发布须署名来源）；**禁止二次销售模型文件；禁止擅自重新分发完整模型文件（不得上传网盘、素材站或其他平台供直接下载）；禁止冒充原作者、删除隐藏作者信息、虚假来源宣传或违法侵权；商业代言/广告/企业宣传/付费商品/商业素材须事先联系作者**。
- 本插件只把下载的模型作为**本地临时测试形象**使用：文件放在 `assets/live2d/model/deepseek-chan/` 并加入 `.gitignore`，不随公开仓库提交或对外打包分发；`scripts/fetch-test-avatar.mjs` 下载时会逐文件校验 SHA-256（不匹配拒绝落盘），已有文件校验不符也会重新下载；如需商业或公开发布，请先联系原作者取得授权或替换为自有/可商用模型。
- 本插件对 `model.model3.json` 做了适配（补充 LipSync = `ParamMouthOpenY`、Expressions 列表；`c_0120` 原模型与署名保留作为加载失败时的回退）。
