# 独立复验报告 · G 批（batch4）· 2026-12-16 09:00–09:20 批次
> **文档状态：historical（历史证据，非当前规范）** · 当前有效设计见 [DESIGN-INDEX.md](DESIGN-INDEX.md)

- 角色：独立验证者（蓝军），只取证不下最终结论
- 工作目录：D:\DSH-PLUGIN\Lysmor
- 复验时间：2026-12-16 09:04–09:30（Asia/Shanghai）
- 环境：Windows / MSYS Bash / `py -3`（Python 3.11）/ node；控制台 GBK 乱码，所有中文输出写文件后按字节/转义读取
- 约束遵守：未执行任何 git reset/checkout/clean；未修改业务代码；只新增 `.tmp-verify/` 下探针脚本与本报告

## 总览

| 项 | 结论 | 关键证据 |
|---|---|---|
| 1) D-07 视频上下文 | VERIFIED | 隔离数据 1h 记录进上下文、3d 记录被 24h 过滤；旧文件已迁到 data/video/ |
| 2) D-16 外部端点同意 | VERIFIED | 7 条 `_usable` 用例全符合预期；现役 loopback usable；/api/send 返回 done 帧 |
| 3) D-20 她的手 | VERIFIED | MODULES 经 CODE 拼接指向 code/lab/hands/hands_server.py；8010 三端点 200 且 running 真实；psutil 可导入 + tasklist 降级 |
| 4) D-21 死代码 | VERIFIED | services/console 不存在；ARMED 仅剩注释；代码区零引用 services/console |
| 5) D-21b 端口抢占加固 | VERIFIED | 6 服务均 `allow_reuse_address = (os.name != "nt")`；负控 A WinError 10048 且 8005 PID/状态未变；负控 B 明确中文报错无 Traceback |
| 6) 回归 | VERIFIED | Python 10+17 全过；node build 通过；node --test 65/65；llm_config.json md5 前后一致 |
| 7) 现役状态 | PARTIAL（状态已取，需关注） | 8001/8004 未监听（chat 实跑 8791）；system-alert ok；8005 /api/state 有 pad |

> 未发现 FAILED 项。第 7 项按「9 端口默认矩阵」口径标 PARTIAL：8001、8004 无监听；现役聊天在 8791（/api/health 200）。

---

## 1) D-07 视频上下文 —— VERIFIED

### 1.1 源码确认：`code/video/bridge.py`

命令：`sed -n '1,45p' code/video/bridge.py`（摘录）

```python
ROOT = os.path.dirname(os.path.abspath(__file__))
# D-07：状态属于数据根，不属于代码目录。鱼脑读的是 data/video/video_recent.json，
# 而这里曾经写 code/video/video_recent.json —— 「她记得刚在视频里聊过什么」因此永久为空，
# 且读取失败被 LOG.debug 吞掉。统一走 paths.data_dir()（LYSMOR_DATA_DIR，缺省仓库 data/）。
from paths import data_dir as _data_dir

_STATE_DIR = os.path.join(_data_dir(), "video")
os.makedirs(_STATE_DIR, exist_ok=True)
VIDEO_PATH = os.path.join(_STATE_DIR, "video_recent.json")
LEGACY_CHAT_PATH = os.path.join(_STATE_DIR, "qq_recent.json")
PENDING_PATH = os.path.join(_STATE_DIR, "pending_memories.json")
```

- `_migrate_old(legacy_basename, new_path)` 定义于 23–36 行；39–41 行对 `video_recent.json`、`qq_recent.json`、`pending_memories.json` 三个旧文件各调用一次，新文件已存在时不覆盖。
- `code/video/paths.py`：`data_dir()` 优先读 `LYSMOR_DATA_DIR`，否则仓库 `data/`（`DEFAULT_DATA_DIR = REPO_ROOT/data`）。

### 1.2 导入链实测（隔离数据根）

命令（workdir=code/video，临时目录，不碰真实 data）：
```
tmp=$(mktemp -d); LYSMOR_DATA_DIR="$tmp" py -3 -c "import sys,os; sys.path.insert(0,os.getcwd()); import bridge; print('VIDEO_PATH='+bridge.VIDEO_PATH); print('LEGACY='+bridge.LEGACY_CHAT_PATH); print('PENDING='+bridge.PENDING_PATH); print('EXISTS_DIR='+str(os.path.isdir(os.path.dirname(bridge.VIDEO_PATH))))"
```
输出摘录：
```
VIDEO_PATH=C:\Users\Administrator\AppData\Local\Temp\tmp.BavlTkTgAA\video\video_recent.json
LEGACY=C:\Users\Administrator\AppData\Local\Temp\tmp.BavlTkTgAA\video\qq_recent.json
PENDING=C:\Users\Administrator\AppData\Local\Temp\tmp.BavlTkTgAA\video\pending_memories.json
EXISTS_DIR=True
```

### 1.3 源码确认：`runtime/fish_runtime/lifekernel/standalone_webchat.py`

- 第 81 行：`VIDEO_RECENT = os.path.join(DATA_ROOT, "video", "video_recent.json")`；`DATA_ROOT` 由 `LYSMOR_DATA_DIR`/`FISH_DATA_ROOT` 决定，未显式指定时回退仓库 `data/`（33–42 行）。
- `_activity_context()`（1237–1272 行）摘录：

```python
items = [x for x in items
         if now - float(x.get("time") or 0) <= 24 * 3600]
...
qq = [x for x in json.load(f)[-2:] if now - float(x.get("time") or 0) <= 6 * 3600]
```

即：视频记录 24h 时效过滤，QQ 记录 6h。

### 1.4 隔离数据实测（临时目录 + LYSMOR_DATA_DIR）

命令：`py -3 .tmp-verify/verify_d07.py`（脚本内容：设 `LYSMOR_DATA_DIR=tempfile.mkdtemp()`，导入 standalone_webchat，写入 1 小时前与 3 天前两条 `video_recent.json` 记录，调用 `_activity_context()`）

输出摘录：
```
DATA_ROOT=C:\Users\ADMINI~1\AppData\Local\Temp\lysmor_d07__2o_ilcu
VIDEO_RECENT=C:\Users\ADMINI~1\AppData\Local\Temp\lysmor_d07__2o_ilcu\video\video_recent.json
VIDEO_UNDER_TMP=True
VIDEO_REL=video/video_recent.json
QQ_RECENT_REL=video/qq_recent.json
CTX_NONEMPTY=True
CTX_HAS_RECENT_1H=True
CTX_HAS_OLD_3D=False
```

### 1.5 现役文件位置

命令：`ls -la code/video/video_recent.json data/video/video_recent.json data/video`
输出摘录：
```
ls: cannot access 'code/video/video_recent.json': No such file or directory
-rwxrwxrwx 1 Administrators None      296 Dec 15 22:54 data/video/video_recent.json
data/video 目录内容：mood_events.jsonl / pending_memories.json / pending_memories.json.lock / video_recent.json
```

---

## 2) D-16 外部端点同意 —— VERIFIED

### 2.1 源码确认：`runtime/fish_runtime/lifekernel/standalone_llm.py`

- `_usable(cfg)`（40–63 行）：
  - 必须存在非空 key 且 api_base 不含 example.invalid；
  - `_loopback(base)` 为真（scheme=http 且 host ∈ 127.0.0.1/localhost/::1）→ True；
  - 否则必须 `base.startswith("https://") and src.get("allow_external") is True`（严格 `is True`）；
  - 其余一律 False。
- `_derive_from_plain(path)`（65–111 行）：回落普通 `config.json` 时同样要求 `llm.get("allow_external") is not True` 即返回 None（102–105 行）。

### 2.2 自跑用例

命令：`py -3 .tmp-verify/verify_d16.py`
输出摘录：
```
loopback_http=True
loopback_localhost=True
loopback_ipv6=True
https_no_allow=False
https_allow_true=True
https_allow_yes=False
https_allow_1=False
http_nonloopback_no_allow=False
LOADCFG_USABLE=True
LOADCFG_BASES=http://127.0.0.1:51049/__lysmor-companion/llm/v1
LOADCFG_LOOPBACK_ALL=True
LOADCFG_DEFAULT_PROVIDER=dsh-host
RESOLVE_OK=True
RESOLVE_BASE=http://127.0.0.1:51049/__lysmor-companion/llm/v1
RESOLVE_HOST=127.0.0.1:51049
```

### 2.3 现役 `llm_config.json`

`runtime/fish_runtime/llm_config.json` 关键字段（key 掩码处理）：
```
default_provider = dsh-host
api_base = http://127.0.0.1:51049/__lysmor-companion/llm/v1
key = [dsh-host-local]
```
`load_config` → `_usable=True`，`resolve` 成功，host=127.0.0.1:51049（loopback）。

### 2.4 真回话（done 帧）

命令：
```
curl -s --max-time 10 http://127.0.0.1:8791/api/health
curl -s -N --max-time 150 -X POST -H 'Content-Type: application/json' --data-binary @.tmp-verify/send_payload.json -o .tmp-verify/send_out.txt -w 'HTTP=%{http_code} TIME=%{time_total}\n' http://127.0.0.1:8791/api/send
```
（payload：`{"text":"在吗？蓝军做一次连通性复验，回我一句就好"}`）

输出摘录：
```
{"ok": true, "mode": "standalone", "port": 8791}
HTTP=200 TIME=5.582194
...
{"t": "在"}
{"t": "，收到了"}
{"done": true, "text": "在，收到了 (｡･ω･｡)ﾉ♡\n复验过啦，别紧张"}
```

---

## 3) D-20 她的手 —— VERIFIED

### 3.1 `open_entry.py` MODULES

```python
MODULES = [
    ("Hub", "hub/server.py", "hub"),
    ("网页聊天", "../runtime/fish_runtime/lifekernel/standalone_webchat.py", "chat"),
    ("画廊", "art/gallery_server.py", "gallery"),
    ("视频通话", "video/server.py", "video"),
    ("生命面板", "lifeviz/server.py", "life"),
    ("记忆星图", "brainviz/server.py", "brain"),
    # D-20：以前指向 services/hands/server.py（参考版，POST /do 一律 501）——
    # 用「打开入口」拉起时她的手只是占位，什么都做不了。改指真实现。
    ("她的手", "lab/hands/hands_server.py", "hands"),
]
```
实际路径拼接（main 中）：`script = os.path.join(CODE, rel)`，`CODE = ROOT/code` → 即 `code/lab/hands/hands_server.py`，存在（48983 bytes）。
注：`lab/hands/hands_server.py` 是相对 `code/` 的路径；相对仓库根是 `code/lab/hands/hands_server.py`。`services/hands/server.py` 仍作为参考实现存在（POST /do 返回 501）。

### 3.2 curl 8010

```
GET http://127.0.0.1:8010/health                 → HTTP=200 {"ok": true, "stopped": false}
GET http://127.0.0.1:8010/running?exe=explorer.exe → HTTP=200 {"ok": true, "exe": "explorer.exe", "running": true}
GET http://127.0.0.1:8010/actions                → HTTP=200 {"ok": true, "actions": ["close_window","draw","lock","media","open_app","screenshot","switch_window","volume"], "apps": [...]}
```

### 3.3 running 是否真实

命令：
```
py -3 -c "import psutil; print('PSUTIL_OK', psutil.__version__); print('EXPLORER_IN_PSUTIL', any((p.info.get('name') or '').lower()=='explorer.exe' for p in psutil.process_iter(['name'])))"
tasklist /fi "imagename eq explorer.exe" /fo csv /nh
```
输出摘录：
```
PSUTIL_OK 7.2.2
EXPLORER_IN_PSUTIL True
"explorer.exe","13892","Console","1","238,616 K"
"explorer.exe","24248","Console","1","114,536 K"
"explorer.exe","41956","Console","1","68,132 K"
```
→ `/running?exe=explorer.exe` 的 `true` 与机器上 explorer.exe 实际存在一致（非硬编码）。

### 3.4 `_process_names` 与 tasklist 降级

`code/lab/hands/hands_server.py` 1230–1255 行：先 `import psutil` + `psutil.process_iter(["name"])`；异常后 `subprocess.run(["tasklist", "/fo", "csv", "/nh"], capture_output=True, timeout=8, creationflags=CREATE_NO_WINDOW)` 解析进程名；再异常返回 `[]`。存在 tasklist 降级路径。

---

## 4) D-21 死代码 —— VERIFIED

命令与输出：
```
$ ls -d services/console
ls: cannot access 'services/console': No such file or directory

$ grep -rn "ARMED" runtime/fish_runtime/lifekernel/standalone_webchat.py
79:# D-21：ARMED（OFFICIAL_WRITER_ARMED 开关文件）全仓无读取方 → 已移除；
（仅注释，无 ARMED 常量定义/读取）

$ grep -rn "services/console" --include='*.py' --include='*.js' --include='*.mjs' --include='*.cjs' --include='*.cmd' --include='*.ps1' --include='*.json' --include='*.html' code runtime scripts setup desktop config dsh-plugin/lysmor-companion/*.mjs
（无输出，0 命中）
```
补充：全仓 grep 时，`services/console` 仅出现在 `dsh-plugin/lysmor-companion/tests/evidence/recall/raw-contract-before.json`（历史契约快照证据文本，非可执行代码引用）。

---

## 5) D-21b 端口抢占加固（重点，含负控） —— VERIFIED

### 5.1 6 个服务的 `_mk_server`

| 服务 | 位置 | 关键实现 |
|---|---|---|
| fish（webchat） | `runtime/fish_runtime/lifekernel/standalone_webchat.py:1977-1985` | `class _Srv(_T): allow_reuse_address = (_os.name != "nt")` |
| lifeviz | `code/lifeviz/server.py:519-528` | 同上 |
| brainviz | `code/brainviz/server.py:523-532` | 同上 |
| houseviz | `code/houseviz/server.py:1072-1081` | 同上 |
| video（panel_stream） | `code/video/panel_stream.py:208-217` | 同上 |
| gallery | `code/art/gallery_server.py:146-155` | 同上 |

（6 处代码块文本一致：`import os as _os` / `from http.server import ThreadingHTTPServer as _T` / `class _Srv(_T): allow_reuse_address = (_os.name != "nt")`）

### 5.2 负控 A：服务在跑时再起 lifeviz（8005）

基线：
```
curl -s http://127.0.0.1:8005/api/state → BEFORE_HTTP=200 BYTES=2920
netstat -ano | grep ':8005 ' → TCP 0.0.0.0:8005 LISTENING PID 69672
```
命令：`timeout 15 py -3 code/lifeviz/server.py > .tmp-verify/neg_a.out 2>&1`
输出摘录（ASCII 过滤）：
```
EXIT=1
--- ASCII 10048 hits ---
      1 OSError
      1 WinError 10048
--- head ---
TA: http://127.0.0.1:8005  ()
Traceback (most recent call last):
  File "D:\DSH-PLUGIN\Lysmor\code\lifeviz\server.py", line 533, in <module>
    _mk_server("0.0.0.0", PORT, Handler).serve_forever()
  File "...\code\lifeviz\server.py", line 528, in _mk_server
    return _Srv((host, port), handler_cls)
  ... self.server_bind() ...
```
负控后：
```
curl -s http://127.0.0.1:8005/api/state → AFTER_HTTP=200 BYTES=2920
netstat -ano | grep ':8005 ' → TCP 0.0.0.0:8005 LISTENING PID 69672（未变）
md5sum state8005_before.json state8005_after.json → 0e3b868427b1f7914c47e41d2ec065eb（两次相同）
```
结论：未绑定成功（WinError 10048），8005 仍由原进程 69672 提供 /api/state。

### 5.3 负控 B：真版 hands 占 8010 时起参考版

命令：`timeout 15 py -3 services/hands/server.py > .tmp-verify/neg_b.out 2>&1`
输出摘录：
```
EXIT=1
Traceback 命中次数：0
ASCII 可见行：
127.0.0.1:8010 [WinError 10048] (//)
   code/lab/hands/hands_server.py scripts/services.ps1
  python server.py --port 8011
Unicode 转义解码（节选）：
"她的手（参考服务）启动失败：127.0.0.1:8010 已被占用（[WinError 10048] 通常每个套接字地址(协议/网络地址/端口)只允许使用一次。）。\r\n 如果你要的是能真正操作键盘鼠标的手：那是 code/lab/hands/hands_server.py，由 scripts/services.ps1 拉起。\r\n 这份是参考实现，仅供接入示例；换端口：python server.py --port 8011"
```
负控后：
```
curl http://127.0.0.1:8010/running?exe=explorer.exe → HTTP=200 {"ok": true, "exe": "explorer.exe", "running": true}
netstat -ano | grep ':8010 ' → TCP 127.0.0.1:8010 LISTENING PID 61492（未变）
```
结论：明确中文报错 + exit 1 + 无裸 Traceback + 未劫持 8010。

### 5.4 残留进程

两个负控进程均以 EXIT=1 立即退出（未触发 timeout 的 124）；8005/8010 的监听 PID 保持 69672/61492 未变，无新增监听端口。

---

## 6) 回归 —— VERIFIED

### 6.1 Python 单测

命令：`py -3 -m unittest tests.test_standalone_llm_provider`
```
LLM_EXIT=0
..........
----------------------------------------------------------------------
Ran 10 tests in 0.007s
OK
```
命令：`py -3 -m unittest tests.test_life_tick_closure`
```
LIFETICK_EXIT=0
...（有 1 条 ResourceWarning: unclosed file，不影响结果）
Ran 17 tests in 0.108s
OK
```

### 6.2 插件构建与 Node 测试

命令（workdir=dsh-plugin/lysmor-companion）：
```
node build.mjs
node --test tests/
```
输出摘录：
```
BUILD_EXIT=0
built lib/

TEST_EXIT=0
# tests 65
# suites 0
# pass 65
# fail 0
# cancelled 0
# skipped 0
# todo 0
# duration_ms 19981.1608
```

### 6.3 `llm_config.json` 未被测试改动

```
测试前：08e7a751fa667b668af56ad14c76d82d  runtime/fish_runtime/llm_config.json
测试后：08e7a751fa667b668af56ad14c76d82d  runtime/fish_runtime/llm_config.json
```

---

## 7) 现役状态 —— PARTIAL（状态已取，有 2 个默认端口未监听）

### 7.1 端口状态

命令：`py -3 .tmp-verify/verify_ports.py`（TCP connect + 首个可用路径 GET）
```
PORT=8001 NAME=chat LISTEN=False HTTP=-
PORT=8002 NAME=gallery LISTEN=True HTTP=200 /
PORT=8003 NAME=video LISTEN=True HTTP=200 /
PORT=8004 NAME=video_https LISTEN=False HTTP=-
PORT=8005 NAME=life LISTEN=True HTTP=200 /
PORT=8006 NAME=brain LISTEN=True HTTP=200 /
PORT=8007 NAME=house LISTEN=True HTTP=200 /
PORT=8009 NAME=hub LISTEN=True HTTP=200 /
PORT=8010 NAME=hands LISTEN=True HTTP=200 /health
PORT=8791 NAME=webchat LISTEN=True HTTP=200 /api/health
```
对照：`configure.py:39-48` 默认 9 端口为 8001(chat)/8002(gallery)/8003(video)/8004(video_https)/8005(life)/8006(brain)/8007(house)/8009(hub)/8010(hands)；现役聊天由 8791 提供（`/api/health` 返回 mode=standalone）。netstat 额外看到 8099(PID 17080)、8900(PID 6120)、9090(PID 25416)、9455(PID 41060) 在监听，未在本批验收范围内，仅记录。

### 7.2 `/api/system-alert`

命令：`curl -s --max-time 8 http://127.0.0.1:8791/api/system-alert`
```
HTTP=200
{"active": false, "at": 0, "status": "ok", "text": ""}
```

### 7.3 8005 `/api/state` 是否有 pad

```
KEYS=105 个（acetylcholine ... worry）
HAS_PAD=True
PAD_TYPE=dict
pad = {"pleasure": 0.0832, "arousal": 0.2213, "dominance": 0.4358}
```

---

## 需关注项（仅陈述事实，不下最终结论）

1. 端口：默认矩阵中的 8001(chat) 与 8004(video_https) 当前无监听；现役聊天在 8791。若验收口径要求 9 端口全绿，则此项不满足；若以现役 8791 为准，则属已知布局差异。
2. D-20 路径：`open_entry.py` 的 `lab/hands/hands_server.py` 是相对 `code/` 拼接，实际文件为 `code/lab/hands/hands_server.py`，不是仓库根下的 `lab/...`。
3. 负控 A 的 lifeviz 端口占用输出为 Python 原生 Traceback（仅含 WinError 10048），未像参考版 hands 那样给出中文友好提示；行为上确已拒绝绑定，但信息可读性弱于负控 B。
4. `services/console` 字样仍存在于 `dsh-plugin/lysmor-companion/tests/evidence/recall/raw-contract-before.json` 的历史证据快照中（非代码引用）。
5. `code/video/bridge.py` 的 `_migrate_old` 使用 `ROOT`（即 code/video）下的旧文件做一次性搬迁；当前 `code/video/video_recent.json` 已不存在，说明迁移或清理已完成。

## 证据文件索引（.tmp-verify/）

- `verify_d07.py` / `verify_d16.py` / `verify_ports.py`：探针脚本
- `send_out.txt`：/api/send 原始 NDJSON
- `neg_a.out` / `neg_b.out`：负控原始输出（GBK）
- `state8005_before.json` / `state8005_after.json`：8005 状态对照
- `ut_llm.out` / `ut_lifetick.out` / `node_build.out` / `node_test.out`：回归输出

---
报告生成：verify-batch4（独立验证者）。输入批次：2026-12-16 09:00–09:20。