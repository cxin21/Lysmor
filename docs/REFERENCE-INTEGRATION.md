# Hub / 她 · 此刻 接入参考
> **文档状态：canonical（当前有效设计/规范）** · 导航见 [DESIGN-INDEX.md](DESIGN-INDEX.md)

这份文档给出公开包的**参考数据约定**，用于把外部的生命状态、情绪激素、手部状态接到 Hub 的只读页面上。它不是某个私人系统的实现，也不包含任何真实路径、账号或密钥。

## 1. 页面数据来源

Hub 的「她 · 此刻」页面是 `code/hub/static/she.html`，读取：

```text
GET /api/she       由 Hub 代理到视频服务的 /api/she-state
GET http://127.0.0.1:8010/api/state   可选：手部参考服务
```

如果你的实现不在默认端口，请在 `config.json` 的 `ports` 中修改，并确保 Hub/视频服务读取同一份配置。

## 2. she_state.json 参考结构

`code/video/server.py` 的 `/api/she-state` 会读取 `state/she_state.json`（路径由你的配置决定）。参考结构：

```json
{
  "emotion_level": "平静",
  "energy": 0.72,
  "hunger": 0.31,
  "thirst": 0.28,
  "adenosine": 0.35,
  "cortisol": 0.22,
  "valence": 0.61,
  "happiness": 0.66,
  "sadness": 0.08,
  "lymph_edema": 0.04,
  "lymph_tenderness": 0.02,
  "lymph_flow": 0.55,
  "lymph_capacity": 0.62,
  "cycle_phase": "follicular",
  "cycle_day": 9,
  "activity": "在窗边发呆",
  "activity_note": "她自己选的",
  "last_update": 1767020000
}
```

说明：

- 数值字段建议使用 `0~1` 浮点；页面会显示百分比和进度条。
- `emotion_level`、`activity`、`cycle_phase` 等文本字段可为空字符串。
- 页面只读，不提供写接口；不要在页面里做状态回写。
- 字段缺失不会报错，页面会自动跳过。

## 3. 生命状态与激素

`services/life` 是六项基础生理状态的参考引擎（精力/饥饿/口渴/困意/情绪/压力）。它不强制包含激素字段；如果你的系统有独立激素模块，建议：

1. 在自己的状态聚合层生成上表字段；
2. 把聚合结果写到 `she_state.json`，不要覆盖原始状态文件；
3. 由真实事件（吃饭、睡觉、互动）走内部接口更新，不暴露 HTTP 写口。

激素字段名只作为**页面展示约定**，不代表医学或生理结论；如使用真实健康数据，请自行评估隐私与合规。

## 4. 手部服务

`services/hands` 提供 `8010` 的参考服务：

```json
{
  "ok": true,
  "hands": [
    {"side": "left", "state": "idle"},
    {"side": "right", "state": "idle"}
  ]
}
```

Hub 页面会直接读取它；如果服务未启动，页面会显示「手的服务没有启动」，而不是空白。真实输入能力请在你的实现里接入，并自行承担权限、游戏条款、反作弊和误操作风险。

## 5. 启动

```text
打开入口.cmd
```

或：

```text
python scripts/../open_entry.py --no-browser
```

`open_entry.py` 会按 `config.json` 的端口启动参考服务；`services/` 下的每个目录也可以单独运行，但不应和主栈抢同一端口。
