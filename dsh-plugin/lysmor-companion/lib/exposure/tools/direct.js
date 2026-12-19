/** 26 个工具中的 17 个直接工具：元数据唯一源（自 src/index.js 逐字迁出，M1 行为保持；lysmor_live2d 于 P2/P3 增补 rig/animate 门控）。 */
export const DIRECT_TOOLS = [
  {
    "id": "lysmor_capabilities",
    "dshName": "lysmor_capabilities",
    "description": "只读能力快照：本插件在宿主里实际拿到了哪些服务（systemPrompt / tools / llm / attachments / credentials / webServer / agents）、配置是否可读、outbox 积压与 primary 会话。缺哪个面就以哪个面为准降级，不猜测。",
    "parameters": {
      "type": "object",
      "properties": {},
      "additionalProperties": false
    },
    "scopes": [
      "bound",
      "rational",
      "control"
    ],
    "access": {
      "kind": "normal"
    },
    "version": 1
  },
  {
    "id": "lysmor_send",
    "dshName": "lysmor_send",
    "description": "可选辅助：把一条发言经 INT-001 桥发给 Lysmor 鱼脑并取回一条独立的鱼脑回复（NDJSON 帧序 t/img/voice/art/done；富事件只报数量）。日常对话直接在 DSH 会话内由她本人思考回应，不需要调用本工具；仅在用户明确要求询问鱼脑或核对后台状态时使用。三段超时：连接 3s、首帧 30s、帧间 15s，总 60s。",
    "parameters": {
      "type": "object",
      "properties": {
        "text": {
          "type": "string",
          "description": "发给鱼脑的发言文本（原样透传，不解析触发词）。"
        },
        "image_b64": {
          "type": "string",
          "description": "可选：base64 图片（带图轮次）。"
        }
      },
      "required": [
        "text"
      ],
      "additionalProperties": false
    },
    "scopes": [
      "bound",
      "rational",
      "control"
    ],
    "access": {
      "kind": "normal"
    },
    "version": 1
  },
  {
    "id": "lysmor_health",
    "dshName": "lysmor_health",
    "description": "探测 Lysmor 鱼脑桥：可达性、mode=standalone 校验与主动性活性，合成三态灯（绿/黄/红）。",
    "parameters": {
      "type": "object",
      "properties": {},
      "additionalProperties": false
    },
    "scopes": [
      "bound",
      "rational",
      "control"
    ],
    "access": {
      "kind": "normal"
    },
    "version": 1
  },
  {
    "id": "lysmor_push",
    "dshName": "lysmor_push",
    "description": "增量拉取她的主动消息与提醒推送（since 游标，at-least-once）。since 缺省/0 = 只返回当前最大 seq 用于初始化，不回放历史。",
    "parameters": {
      "type": "object",
      "properties": {
        "since": {
          "type": "number",
          "description": "上次游标（seq）。0 或缺省=只初始化到当前最大 seq，不回放历史。"
        }
      },
      "additionalProperties": false
    },
    "scopes": [
      "bound",
      "rational",
      "control"
    ],
    "access": {
      "kind": "normal"
    },
    "version": 1
  },
  {
    "id": "lysmor_doodles",
    "dshName": "lysmor_doodles",
    "description": "读取她最新的简笔画（无参）。",
    "parameters": {
      "type": "object",
      "properties": {},
      "additionalProperties": false
    },
    "scopes": [
      "bound",
      "rational",
      "control"
    ],
    "access": {
      "kind": "normal"
    },
    "version": 1
  },
  {
    "id": "lysmor_rational_mode",
    "dshName": "lysmor_rational_mode",
    "description": "绝对理智模式开关（仅当前会话）：用户要求开启/关闭/查询时调用。on=开启纯理性任务执行（无情感化表达、直接给结论）；off=关闭；status=查询当前状态。",
    "parameters": {
      "type": "object",
      "properties": {
        "action": {
          "type": "string",
          "enum": [
            "on",
            "off",
            "status"
          ],
          "description": "on | off | status"
        }
      },
      "required": [
        "action"
      ],
      "additionalProperties": false
    },
    "scopes": [
      "bound",
      "rational",
      "control"
    ],
    "access": {
      "kind": "normal"
    },
    "version": 1
  },
  {
    "id": "lysmor_today",
    "dshName": "lysmor_today",
    "description": "读取她今天的摘要快照（鱼脑 /api/today-summary：当日醒来/经历/情绪等汇总）。",
    "parameters": {
      "type": "object",
      "properties": {},
      "additionalProperties": false
    },
    "scopes": [
      "bound",
      "rational",
      "control"
    ],
    "access": {
      "kind": "normal"
    },
    "version": 1
  },
  {
    "id": "lysmor_proactive",
    "dshName": "lysmor_proactive",
    "description": "读取她的主动性循环状态（鱼脑 /api/proactive-status：live/心跳/上次触发等；诊断 state_stale 用）。",
    "parameters": {
      "type": "object",
      "properties": {},
      "additionalProperties": false
    },
    "scopes": [
      "bound",
      "rational",
      "control"
    ],
    "access": {
      "kind": "normal"
    },
    "version": 1
  },
  {
    "id": "lysmor_alert",
    "dshName": "lysmor_alert",
    "description": "读取她的生命健康警报（鱼脑 /api/system-alert：active/status/text；无警报时如实返回 ok）。",
    "parameters": {
      "type": "object",
      "properties": {},
      "additionalProperties": false
    },
    "scopes": [
      "bound",
      "rational",
      "control"
    ],
    "access": {
      "kind": "normal"
    },
    "version": 1
  },
  {
    "id": "lysmor_screen",
    "dshName": "lysmor_screen",
    "description": "读取她「看一眼」屏幕后写下的笔记（鱼脑 /api/screen：她主动观察用户屏幕的描述，非实时截屏）。",
    "parameters": {
      "type": "object",
      "properties": {},
      "additionalProperties": false
    },
    "scopes": [
      "bound",
      "rational",
      "control"
    ],
    "access": {
      "kind": "normal"
    },
    "version": 1
  },
  {
    "id": "lysmor_see",
    "dshName": "lysmor_see",
    "description": "看对方/屏幕（实时视觉）：视频通话中请求页面立刻抓取一帧经用户授权的摄像头或屏幕共享画面（用户在视频通话里点了共享屏幕时优先屏幕），交给宿主多模态模型生成第一人称观察并返回给你。用户问「你看见我了吗/看看我/我现在的样子」或你想确认对方状态时调用。只在视频通话进行中且控制会话可用；没有收到画面或模型失败会如实说明，绝不假装看见。插件不保存原始帧、只保留文字观察；帧会交给宿主 attachments/多模态模型服务处理，其存储遵循宿主策略。帧上限 512KB（前端 320×240 JPEG）。",
    "parameters": {
      "type": "object",
      "properties": {
        "question": {
          "type": "string",
          "description": "可选：你想从画面里确认什么（例如“对方在笑吗/穿了什么颜色的衣服”）；缺省=自然描述你看到的。"
        },
        "fresh": {
          "type": "boolean",
          "description": "是否要求页面新抓一帧，默认 true；false 时优先返回最近一次观察。"
        }
      },
      "additionalProperties": false
    },
    "scopes": [
      "bound",
      "rational",
      "control"
    ],
    "access": {
      "kind": "normal"
    },
    "version": 1
  },
  {
    "id": "lysmor_draw",
    "dshName": "lysmor_draw",
    "description": "请她画一幅画（鱼脑 POST /api/draw：idea=画什么，title=标题）。服务端预算最长 900s；生图后端（ComfyUI）未安装时会如实报错——那是环境阻塞，不是她拒绝。",
    "parameters": {
      "type": "object",
      "properties": {
        "idea": {
          "type": "string",
          "description": "画的内容描述。"
        },
        "title": {
          "type": "string",
          "description": "可选：画作标题。"
        }
      },
      "required": [
        "idea"
      ],
      "additionalProperties": false
    },
    "scopes": [
      "bound",
      "rational",
      "control"
    ],
    "access": {
      "kind": "normal"
    },
    "version": 1
  },
  {
    "id": "lysmor_state",
    "dshName": "lysmor_state",
    "description": "读取她此刻的生理/情绪状态（生命面板 8005 /api/state 实时值；端点不可达回落读 life_state.json；只读）。",
    "parameters": {
      "type": "object",
      "properties": {},
      "additionalProperties": false
    },
    "scopes": [
      "bound",
      "rational",
      "control"
    ],
    "access": {
      "kind": "normal"
    },
    "version": 1
  },
  {
    "id": "lysmor_memory",
    "dshName": "lysmor_memory",
    "description": "检索与维护她的长期记忆（livingmemory.db documents 表）。action=search/find：按 FTS5/关键词检索（q=关键词；不带 q 返回最近条目；过滤 archived/deleted/forgotten，按重要度/新近/长期事实综合排序）。action=correct：纠正一条记忆（id=旧记忆 id，text=新内容），旧条目归档留底并写入新条目（source=memory_correct）。action=forget：按用户要求永久遗忘一条记忆（id），经统一写者删除并同步移除 FTS。图谱召回在鱼脑服务端；search 只读，correct/forget 只通过受控 memory_correct CLI + memory_writer 写入，绝不绕过写者。涉及隐私/他人信息或用户未明确要求时不得擅自纠正或遗忘。",
    "parameters": {
      "type": "object",
      "properties": {
        "action": {
          "type": "string",
          "enum": [
            "search",
            "find",
            "correct",
            "forget"
          ],
          "description": "search/find（默认）| correct（纠正）| forget（永久遗忘）"
        },
        "q": {
          "type": "string",
          "description": "search/find 的检索关键词（FTS5 + 子串 + 内容词；大小写不敏感）。缺省=最近记忆。"
        },
        "limit": {
          "type": "number",
          "description": "search/find 最多返回条数（默认 10，上限 50）。"
        },
        "id": {
          "type": "number",
          "description": "correct/forget：要修改的记忆条目数字 id（来自 search 结果行首 [id]）。"
        },
        "text": {
          "type": "string",
          "description": "correct：修正后的新内容（最多 4000 字）。"
        },
        "why": {
          "type": "string",
          "description": "correct/forget：原因说明（最多 200 字，留痕可审计）。"
        }
      },
      "additionalProperties": false
    },
    "scopes": [
      "bound",
      "rational",
      "control"
    ],
    "access": {
      "kind": "normal"
    },
    "version": 1
  },
  {
    "id": "lysmor_persona",
    "dshName": "lysmor_persona",
    "description": "只读查看她的人格卡（鱼脑身份文件：identity / anchor / traits / beliefs / origin events）与当前会话的注入状态（稳定前缀 + 每步易变）。绝不写身份文件。",
    "parameters": {
      "type": "object",
      "properties": {},
      "additionalProperties": false
    },
    "scopes": [
      "bound",
      "rational",
      "control"
    ],
    "access": {
      "kind": "normal"
    },
    "version": 1
  },
  {
    "id": "lysmor_voice",
    "dshName": "lysmor_voice",
    "description": "她的语音面（小米 MiMo）：action=status 查看语音配置状态（是否缺 Key/当前模式/情绪）；action=emotion 设置或清除当前会话的情绪语气（如 gentle/happy/sad/angry/shy/surprised/thinking/sleepy/love，同时联动 Live2D 表情，并影响之后流式朗读的语气）；speak 把文本合成到本地音频文件（遵循音色模式 design/clone/preset，可带 emotion 与 style）；preview 用音色描述试听；transcribe 识别本地 wav/mp3。语音不生成回复文本、不写对话。",
    "parameters": {
      "type": "object",
      "properties": {
        "action": {
          "type": "string",
          "description": "status | emotion | speak | transcribe | preview"
        },
        "text": {
          "type": "string",
          "description": "speak：要朗读的文本；preview：试听文本（可空）"
        },
        "prompt": {
          "type": "string",
          "description": "preview：音色描述（缺省用她的内置音色描述）"
        },
        "file": {
          "type": "string",
          "description": "transcribe：插件状态目录内的本地音频文件绝对路径（仅 wav/mp3，≤10MB；越界路径会被拒绝）"
        },
        "style": {
          "type": "string",
          "description": "可选：风格标签，如「温柔」"
        },
        "emotion": {
          "type": "string",
          "description": "可选：情绪 id/中文（gentle/happy/sad/angry/shy/surprised/thinking/sleepy/love）；action=emotion 时设为当前会话语气，空串=清除"
        },
        "intensity": {
          "type": "number",
          "description": "可选：情绪强度 0..1，缺省 0.6"
        },
        "mode": {
          "type": "string",
          "description": "可选：覆盖音色模式 design | clone | preset（缺省用配置）"
        },
        "voice": {
          "type": "string",
          "description": "可选：preset 模式的预置音色名"
        },
        "cloneRef": {
          "type": "string",
          "description": "可选：clone 模式的参考音频 data URL 或本地文件路径"
        }
      },
      "required": [
        "action"
      ],
      "additionalProperties": false
    },
    "scopes": [
      "bound",
      "rational",
      "control"
    ],
    "access": {
      "kind": "normal"
    },
    "version": 1
  },
  {
    "id": "lysmor_live2d",
    "dshName": "lysmor_live2d",
    "description": "控制她的 Live2D 形象（新客户端 SSE+800ms 轮询兜底）。op=list 查动作/情绪/motion 组/表情/参数与 camera/stage 范围；op=rig 只读查真实模型画像（controls/能力/道具/范围）；op=emotion 同时驱动表情动作与声音语气；op=action/motion/expression 播预设/模型动作/表情；op=params/look/camera/stage/perform 直控参数、视线、镜头、站位与编排；op=reset 立即停表演并回到默认 bust。表演为多通道：内联标记（仅宿主确认过滤时）、工具、系统导演兜底；控制会话不再强制每轮调用本工具。自由动作与工坊能力按配置门控并在开启后出现在本说明。只控制形象，不生成文本、不写对话。",
    "parameters": {
      "type": "object",
      "properties": {
        "op": {
          "type": "string",
          "enum": [
            "list",
            "rig",
            "animate",
            "workshop",
            "action",
            "motion",
            "params",
            "look",
            "expression",
            "emotion",
            "perform",
            "camera",
            "stage",
            "reset"
          ],
          "description": "list / rig / animate（门控）/ workshop（门控）/ emotion / action / expression / perform / motion / params / look / camera / stage / reset"
        },
        "action": {
          "type": "string",
          "description": "op=action 时的动作 id、中文别名，或当前模型 motionGroups 的真实组名（大小写不敏感）"
        },
        "emotion": {
          "type": "string",
          "description": "op=emotion 时的情绪 id 或中文（gentle/happy/sad/angry/shy/surprised/thinking/sleepy/love）"
        },
        "intensity": {
          "type": "number",
          "description": "op=emotion 时的情绪强度 0..1，缺省 0.6"
        },
        "name": {
          "type": "string",
          "description": "op=expression 时的模型表情 canonical 名或中文 label（来自 op=list 的 expressions）"
        },
        "steps": {
          "type": "array",
          "description": "op=perform 时的步骤数组（1..8 个命令对象，可含 op/action/emotion/preset/expression/group/look/params/camera/stage 及 preset/zoom/scale/x/y 与 delayMs 0..5000）",
          "items": {
            "type": "object",
            "additionalProperties": true
          }
        },
        "group": {
          "type": "string",
          "description": "op=motion 时的 motion 组名（来自 op=list 的 motionGroups）；op=rig 时可作为 controls 分组过滤"
        },
        "index": {
          "type": "number",
          "description": "op=motion 时的组内下标，缺省 0"
        },
        "priority": {
          "type": "number",
          "description": "op=motion 时的动作优先级 1..3，缺省 2（0=NONE 不可播放）"
        },
        "params": {
          "type": "object",
          "additionalProperties": {
            "type": "number"
          },
          "description": "op=params 时的参数表：{\"ParamAngleX\":20,\"ParamEyeLOpen\":0.4}，最多 32 个"
        },
        "durationMs": {
          "type": "number",
          "description": "op=params 时的过渡时长（0..10000），缺省 600；hold=true 时缺省 0"
        },
        "easing": {
          "type": "string",
          "enum": [
            "linear",
            "easeIn",
            "easeOut",
            "easeInOut",
            "step"
          ],
          "description": "op=params 的缓动，缺省 easeOut"
        },
        "hold": {
          "type": "boolean",
          "description": "op=params 时是否常驻保持（不自动回落），缺省 false"
        },
        "preset": {
          "type": "string",
          "enum": [
            "face",
            "bust",
            "half",
            "full"
          ],
          "description": "op=camera 的取景预设：face 特写 / bust 上半身近景（默认）/ half 半身 / full 全身带边距"
        },
        "zoom": {
          "type": "number",
          "description": "op=camera 镜头缩放 0.6..2.2（在 preset 基准上倍率，缺省 1）"
        },
        "scale": {
          "type": "number",
          "description": "op=stage 角色站位缩放 0.6..1.6（缺省 1）"
        },
        "x": {
          "type": "number",
          "description": "op=look：横向朝向 -1..1；op=camera：镜头横向偏移 -1..1（正=镜头向右看，主体左移）；op=stage：角色横向站位 -1..1（正=向右）"
        },
        "y": {
          "type": "number",
          "description": "op=look：纵向朝向 -1..1；op=camera：镜头纵向偏移 -1..1（正=镜头向下看，主体上移）；op=stage：角色纵向站位 -1..1（正=向下）"
        },
        "follow": {
          "type": "boolean",
          "description": "op=look 时是否跟随鼠标"
        },
        "note": {
          "type": "string",
          "description": "可选：为什么做这个动作（只记在队列条目里，≤40 字）"
        },
        "detail": {
          "type": "string",
          "enum": [
            "summary",
            "full",
            "references"
          ],
          "description": "op=rig 的返回粒度：summary（默认，紧凑）/ full（按 group 分页 controls，单页≤80）/ references（motion 参考摘要）"
        },
        "limit": {
          "type": "integer",
          "description": "op=rig detail=full 时单页 controls 数量（1..80，缺省 80）"
        },
        "offset": {
          "type": "integer",
          "description": "op=rig detail=full 的分页偏移（缺省 0）"
        },
        "program": {
          "type": "object",
          "additionalProperties": true,
          "description": "op=animate 的 MotionProgram（schemaVersion:1，durationMs 500..8000，tracks 1..24 每轨3..24键，总键≤256；key=[归一化时间0..1, 值-1..1, 可选缓动]；stageTracks/cameraTracks/events 同轴；先 op=rig 查可用 control 与范围；眨眼需 overrideBlink:true 且须 rig 支持；抓取任意物/全身走等不支持语义会被拒）"
        },
        "cues": {
          "type": "array",
          "items": {
            "type": "object",
            "additionalProperties": true
          },
          "description": "op=animate 的实时 cue 数组（1..3 条；每条 durationMs 300..5000、tracks 1..40 每轨3..64键、总键≤512）"
        },
        "dryRun": {
          "type": "boolean",
          "description": "op=animate 时只校验/编译预演：不入队、不触发客户端动作、不写任何文件"
        },
        "workshop": {
          "type": "object",
          "additionalProperties": false,
          "properties": {
            "action": { "type": "string", "enum": ["list", "save", "load", "preview", "delete", "disable", "enable", "export", "stats", "repair"] },
            "id": { "type": "string" },
            "name": { "type": "string" },
            "outDir": { "type": "string" },
            "play": { "type": "boolean" },
            "includeDisabled": { "type": "boolean" }
          },
          "required": ["action"]
        }
      },
      "required": [
        "op"
      ],
      "additionalProperties": false
    },
    "scopes": [
      "bound",
      "rational",
      "control"
    ],
    "access": {
      "kind": "normal"
    },
    "version": 1,
    "opGates": {
      "animate": "live2d.freeMotion.enabled",
      "workshop": "live2d.workshop.enabled"
    },
    "gatedAppend": {
      "animate": "op=animate（需配置 live2d.freeMotion.enabled 且客户端已握手 clipMixer）：提交受约束 MotionProgram（program）或实时 cues；非法返回 code/retry_reason/path；支持 dryRun 只校验不入队。固定动作表外的复杂表演优先用 animate；每轮最多尝试 2 次（含校验失败），失败按 retry_reason 修正或回退 op=action/perform/emotion。",
      "workshop": "op=workshop（需配置 live2d.workshop.enabled）：管理本机 ~/.dsh/lysmor-companion/live2d-motions 下的动作工坊；save 用顶层 program（更严格参数：时长500..8000、淡入淡出200..500、1..24轨/3..24键/总≤256）；preview 可给在线新客户端渲染；export 仅显式写独立 outDir。"
    }
  }
]
