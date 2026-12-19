/** DSH 工作区/会话/模型管理工具（9 个）：元数据唯一源；control-only 5 个，只读 4 个。 */
export const CALL_TOOLS = [
  {
    "id": "lysmor_workspaces_list",
    "dshName": "lysmor_workspaces_list",
    "description": "只读列出 DSH 的全部工作区（id、标题、路径、会话数、会话 id 列表；builtin=true 表示插件内置的 Lysmor-Sessions 通话工作区）。管理会话前先用它确认工作区。",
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
      "kind": "readonly"
    },
    "serialize": "json",
    "version": 1
  },
  {
    "id": "lysmor_sessions_list",
    "dshName": "lysmor_sessions_list",
    "description": "只读列出 DSH 的工作区会话（可按工作区过滤）。返回 sessionId、标题、所属工作区、运行/空白/agentAvailable 状态、更新时间、agentPreset，以及该会话是否已绑定 Lysmor（bound）、是否启用绝对理智模式（rational）、是否为通话控制会话（control）、是否为主会话（primary）、当前是否实际获得 Lysmor 注入（active）。给已有会话发消息或改设置前用它确认目标。",
    "parameters": {
      "type": "object",
      "properties": {
        "workspace": {
          "type": "string",
          "description": "可选：工作区 id 或标题（如 Lysmor-Sessions、项目名）；省略列出全部工作区的会话。"
        },
        "limit": {
          "type": "integer",
          "description": "可选：最多返回多少条，默认 50，上限 100。"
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
      "kind": "readonly"
    },
    "serialize": "json",
    "version": 1
  },
  {
    "id": "lysmor_workspace_create",
    "dshName": "lysmor_workspace_create",
    "description": "在已有目录上注册（或取回）一个 DSH 工作区。path 必须是本机已存在的目录；本工具不创建目录。title 可选（重复注册同路径时若标题不同会尝试改标题）。",
    "parameters": {
      "type": "object",
      "properties": {
        "path": {
          "type": "string",
          "description": "已存在的目录绝对路径。"
        },
        "title": {
          "type": "string",
          "description": "可选：工作区标题。"
        }
      },
      "required": [
        "path"
      ],
      "additionalProperties": false
    },
    "scopes": [
      "control"
    ],
    "access": {
      "kind": "control-only"
    },
    "serialize": "json",
    "version": 1
  },
  {
    "id": "lysmor_workspace_update",
    "dshName": "lysmor_workspace_update",
    "description": "重命名一个已有 DSH 工作区。workspace 传工作区 id 或唯一标题，title 传新标题。",
    "parameters": {
      "type": "object",
      "properties": {
        "workspace": {
          "type": "string",
          "description": "工作区 id 或唯一标题。"
        },
        "title": {
          "type": "string",
          "description": "新标题（必填）。"
        }
      },
      "required": [
        "workspace",
        "title"
      ],
      "additionalProperties": false
    },
    "scopes": [
      "control"
    ],
    "access": {
      "kind": "control-only"
    },
    "serialize": "json",
    "version": 1
  },
  {
    "id": "lysmor_models_list",
    "dshName": "lysmor_models_list",
    "description": "只读列出当前 DSH 可用模型（按提供方分组），并给出默认模型选择。创建会话要指定模型前先查；返回项的 provider + id 即 selectModel 可用的路由。",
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
      "kind": "readonly"
    },
    "serialize": "json",
    "version": 1
  },
  {
    "id": "lysmor_session_create",
    "dshName": "lysmor_session_create",
    "description": "在指定工作区创建一个新的 DSH 会话（强制新 sessionId，不复用空白会话），新会话默认绑定 Lysmor（bound=true，rational=false；不自动设置/抢占 __primary：无主会话时 bound 本就 active，已有别的主会话时仅绑定为附着会话 active=false，不改已有主会话）。可选设置标题、agent 预设、模型（provider/model/reasoningEffort）和初始用户指令。工作区用 id 或标题；模型用 provider+model 或直接给 model（唯一匹配时）；任何一步失败都会在返回里如实说明，返回 active/primary 表示实际状态。",
    "parameters": {
      "type": "object",
      "properties": {
        "workspace": {
          "type": "string",
          "description": "目标工作区 id 或标题（必填）。"
        },
        "prompt": {
          "type": "string",
          "description": "可选：创建后立即以 queue 模式发给新会话的第一条用户指令。"
        },
        "title": {
          "type": "string",
          "description": "可选：新会话的标题。"
        },
        "agentPreset": {
          "type": "string",
          "description": "可选：agent 预设 id 或显示名。"
        },
        "provider": {
          "type": "string",
          "description": "可选：模型提供方 id；省略时按 model 在所有提供方中唯一匹配。"
        },
        "model": {
          "type": "string",
          "description": "可选：模型 id（或 provider/model）。"
        },
        "reasoningEffort": {
          "type": "string",
          "description": "可选：推理强度（模型支持时）。"
        }
      },
      "required": [
        "workspace"
      ],
      "additionalProperties": false
    },
    "scopes": [
      "control"
    ],
    "access": {
      "kind": "control-only"
    },
    "serialize": "json",
    "version": 1
  },
  {
    "id": "lysmor_session_send",
    "dshName": "lysmor_session_send",
    "description": "给一个已有 DSH 会话发用户消息。session 可以是精确 sessionId，或会话标题（必须唯一）。mode=queue（默认，排队/空闲即开始）或 steer（插话当前轮）。不修改模型/预设/理智模式。",
    "parameters": {
      "type": "object",
      "properties": {
        "session": {
          "type": "string",
          "description": "目标会话的 sessionId 或唯一标题。"
        },
        "text": {
          "type": "string",
          "description": "要发送给该会话的用户消息正文。"
        },
        "mode": {
          "type": "string",
          "enum": [
            "queue",
            "steer"
          ],
          "description": "可选：queue（默认）或 steer。"
        }
      },
      "required": [
        "session",
        "text"
      ],
      "additionalProperties": false
    },
    "scopes": [
      "control"
    ],
    "access": {
      "kind": "control-only"
    },
    "serialize": "json",
    "version": 1
  },
  {
    "id": "lysmor_session_update",
    "dshName": "lysmor_session_update",
    "description": "针对一个已有 DSH 会话管理 Lysmor 接入设置：bound（是否绑定 Lysmor）与 rational（是否启用绝对理智模式）。session 可以是精确 sessionId 或唯一标题；至少给 bound 或 rational 布尔字段。新建会话默认 bound=true。不自动设置/抢占 __primary：无主会话（__primary 为空）时 bound=true 本就 active；已有别的主会话时默认只绑定为附着会话（active=false），只有明确传 takeover:true 且 bound:true 才接管 __primary；bound=false 会清除本会话的主会话资格（若它正是主会话）。通话控制会话由插件托管，不能解绑或接管主会话，但可以切自己的 rational；不修改全局默认模型。",
    "parameters": {
      "type": "object",
      "properties": {
        "session": {
          "type": "string",
          "description": "目标会话的 sessionId 或唯一标题。"
        },
        "bound": {
          "type": "boolean",
          "description": "可选：是否绑定 Lysmor（true=绑定；不写 __primary，无主会话时 bound 即 active；false=解绑并清除本会话主会话资格（若它正是主会话）；控制会话不可解绑）。"
        },
        "rational": {
          "type": "boolean",
          "description": "可选：是否启用该会话的绝对理智模式。"
        },
        "takeover": {
          "type": "boolean",
          "description": "可选（默认 false）：仅在 bound:true 且用户明确要求把 Lysmor 主会话切到该会话时传 true 接管 __primary，旧主会话降级。"
        }
      },
      "required": [
        "session"
      ],
      "additionalProperties": false
    },
    "scopes": [
      "control"
    ],
    "access": {
      "kind": "control-only"
    },
    "serialize": "json",
    "version": 1
  },
  {
    "id": "lysmor_delegations_list",
    "dshName": "lysmor_delegations_list",
    "description": "只读监控自己派发的任务：返回当前调用会话通过 lysmor_session_create/lysmor_session_send 派发过的会话任务实时状态（running / queued / waiting_input / completed / dispatched / missing），以及本会话派出的 DSH 子代理（优先读 DSH subagents.listDescendants 目录，给出 activity/mode/path；服务不可用时回退 sessionController.list 的 origin=subagent、parentSessionId=当前会话）。通话控制会话既可自己执行任务，也可在派发后周期性调用本工具监听进度、汇报完成或阻塞。",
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
      "kind": "readonly"
    },
    "serialize": "json",
    "version": 1
  }
]
