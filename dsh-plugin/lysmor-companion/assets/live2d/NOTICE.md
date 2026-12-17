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

- 这是一份**临时占位**形象：仓库里没有自有的 deepseek娘 模型，先用上游授权明确的鲸鱼娘顶上。
- 缺模型或缺运行时，插件的悬浮弹窗会如实说明原因并退回原生 SVG 形象（不伪造模型）。