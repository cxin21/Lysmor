# Live2D 素材与运行时许可 / License for Live2D assets

本目录让 DSH 插件（dsh-lysmor-companion）在没有视频服务的情况下也能显示她的 Live2D 形象。

## 随包回退模型 c_0120（鲸鱼娘）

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

- 公开仓库/包只含回退模型 `c_0120`；临时测试形象 **DeepSeek娘 Live2D v4z7** 不随公开仓库提交或 npm 打包分发，由本地脚本按原仓库 Release 下载（见下节）。
- 缺模型或缺运行时，插件的悬浮弹窗会如实说明原因并退回原生 SVG 形象（不伪造模型）。

## 临时测试形象：DeepSeek娘 Live2D v4z7

- 来源：https://github.com/jingshendegege/deepseek-niang-live2d （Release `v4z7`，附件 `DeepSeekNiang-v4z7.zip`）。
- 署名：**DeepSeek娘 Live2D 皮套 · 制作 donkyi**（https://github.com/jingshendegege/deepseek-niang-live2d）；人设 **@ZipZipPipe**；原型角色 **“溟月” @上善无形**（CC BY-NC-SA 4.0）。本项目与 DeepSeek 公司及相关 AI 公司无关。
- 许可：模型、贴图、动作、表情、物理与发布包按 **CC BY-NC-SA 4.0**（https://creativecommons.org/licenses/by-nc-sa/4.0/legalcode.zh-hans）发布。可以转载、修改、再创作；**必须署名、注明是否修改、不得商用、再创作的作品必须沿用同一许可**。商业代言/广告/企业宣传/付费商品/商业素材须事先取得原作者授权。
- 本插件的修改说明：为适配 DSH 插件，仅对运行时清单做本地适配（生成 `model.model3.json`：表达式 `Name` 归一为 ASCII canonical、保留中文 `Label`；`Idle` 组归一为 `idle`；重排贴图/动作路径）；未修改上游模型美术、moc3 或动作文件。
- 分发约束：完整模型仅通过 `scripts/fetch-test-avatar.mjs` 从原仓库 Release 下载到 `assets/live2d/model/deepseek-niang/`（本地 `.gitignore` 忽略、`package.json`/`.npmignore` 排除），**不得把模型文件提交到本仓库或打进 npm/插件包，不得二次销售或擅自重新分发完整模型**。
- 脚本下载后校验 Release ZIP SHA-256 与解压后 moc3 SHA-256；缺失、校验失败或加载失败时回退随包 `c_0120`。如需商业使用或公开发布，请先联系原作者取得授权或替换为自有/可商用模型。
