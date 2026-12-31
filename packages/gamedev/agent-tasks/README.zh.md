---
description: "通过 WASD Engine 的 MCP 服务器连接的 agent（智能体）交给 WASD Engine 自己的 agent 的任务：agent_send 交出一个任务或一条关于任务的消息，并返回该 agent 最先说的话，agent_wait 等待它的报告或问题，agent_stop 结束它的工作；每个任务在游戏项目中都有自己的会话，用户可以在其中跟读、回答或接手，也只有用户在其中批准。"
kind: "package-reference"
---

# @deepseek-ai/dsh-agent-tasks

[English](README.md) | 中文

## 概述

agent 任务插件让通过 WASD Engine 的 MCP 服务器连接的 agent（智能体），例如 Muse 或 Claude Code，把任务交给 WASD Engine 自己的 agent。`agent_send` 交出任务并返回该 agent 最先说的话，`agent_wait` 等待它的报告或问题，`agent_stop` 结束它的工作。每个任务在游戏项目中都有自己的会话，用户可以在其中跟读、回答或接手。工具的文字仍把游戏工具作为已连接 agent 自己的工作方式，并告诉它何时应当交出任务。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

### 默认组合

WASDEngine 覆盖层 [`game-tools.cordis.patch.yml`](../../bundle/web-app/wasdengine/game-tools.cordis.patch.yml) 把 `agent-tasks` 行插入每个 Web 和 Desktop 配置：

```yaml
- id: agent-tasks
  name: '@deepseek-ai/dsh-agent-tasks'
```

插件页面以“智能体任务”之名列出这一行，其开关会在配置补丁中写入 `- id: agent-tasks` 和 `disabled: true` 来关闭它，这会从已连接的 agent 那里收回这些工具，任务的会话则保留。插件需要 `agents` 和 `sessionProjections` 服务。它在 [`@deepseek-ai/dsh-game-mcp`](../game-mcp/README.zh.md) 的 `gameMcp` 服务运行期间提供工具，该服务也负责打开任务的会话。游戏项目列表来自 `workspaceRegistry` 服务，`subagents` 说明任务的 agent 的助手是否仍在工作，`jobs` 则说明它让哪些命令继续运行。

| 字段 | 默认值 | 含义 |
|---|---|---|
| `firstWordsMs` | `45000` | `agent_send` 等待 WASD Engine 的 agent 最先说的话的最长时间；它短于 60 秒，因为有些 agent 会在 60 秒后结束工具调用 |
| `waitMs` | `300000` | 调用未设置 `seconds` 时 `agent_wait` 的最长等待时间；不得长于 `maxWaitMs` |
| `maxWaitMs` | `1800000` | `agent_wait` 的调用可以设置的最长等待时间 |
| `stopMs` | `10000` | `agent_stop` 等待工作结束的最长时间 |
| `settleMs` | `1000` | 轮次结束、问题或决定必须持续多久，调用才会报告它，因为 agent 可能在一个轮次之后立即开始下一个，插件也可能立即作答 |
| `maxProjects` | `20` | `agent_send` 在调用未带 `project` 时最多列出的游戏项目数 |

### 工具

| 工具 | 参数 | 作用 |
|---|---|---|
| `agent_send` | `project`、`task`、`message` | 给 WASD Engine 的 agent 一个新任务，回答它的问题，或就某个任务给它写消息 |
| `agent_wait` | `project`、`task`、`seconds` | 等到该 agent 结束工作或需要回答，并返回它的报告或问题 |
| `agent_stop` | `project`、`task` | 停止该 agent、它的助手，以及它留在后台运行的命令 |

`project` 是任务的 agent 所用文件夹的绝对路径：游戏项目的文件夹，或已连接的 agent 为自己的工作创建的该项目的 Git worktree（[任务的会话](../game-mcp/README.zh.md#sessions-of-tasks)）。不带它的 `agent_send` 不发送任何内容，而是列出用户的游戏项目，最近的在前，供不知道文件夹的 agent 使用。`task` 是 1 到 40 个字符的标题，例如 `Frame drops`；只有大小写不同的标题指同一个任务。

已连接的 agent 在该文件夹中没有用过的标题会开始一个新任务，它在一个新会话中进行，会话以该 agent 的名称和任务标题命名，例如 “Muse: Frame drops”。指定一个文件夹会把它注册为游戏项目，与在那里运行游戏时一样（[任务的会话](../game-mcp/README.zh.md#sessions-of-tasks)）。同一标题和文件夹会在原来的会话中继续该任务，即使任务已经结束，或者任一 agent 或 WASD Engine 重新启动过，因此 WASD Engine 的 agent 仍然知道自己做过什么。用户归档或删除该会话后，同一标题会开始一个新会话，结果会说明其中的 agent 对之前的工作一无所知。发给正在工作的 agent 的消息会在下一个步骤进入它当前的轮次。任务可以同时进行，每个任务都有自己的 agent。

一旦该 agent 就这条消息说了什么、提出问题或结束工作，`agent_send` 就会返回，最迟在 `firstWordsMs` 之后返回；届时它会说明该 agent 正在工作，或者还没有读到这条消息。把 `seconds` 设为 0 的 `agent_wait` 只查看状态。已结束的任务保留其报告，因此之后每次 `agent_wait` 都会再次返回它，即使用户此后又给该 agent 写过消息：这时结果先给出报告，再给出用户的消息带来的进展。已连接的 agent 取消的调用或中断的调用只结束等待：WASD Engine 的 agent 会继续工作。

如果该 agent 结束轮次时，它启动的命令仍在后台运行，命令结束后它会自行继续。此时 `agent_wait` 返回这些命令以及该 agent 最近说的话，下一次 `agent_wait` 则等待这些命令带来的结果。一直运行的命令（例如服务器）不会自行结束等待，因此该 agent 最近说的话就是它的报告。

`agent_stop` 停止该 agent 及其助手，结束该 agent 留在后台运行的命令，并撤回已连接的 agent 发出而它尚未读到的消息。用户排队的消息仍留在队列中，与用户自己停止时一样，该 agent 做过的改动则留在项目中。

### 问题与决定

WASD Engine 的 agent 用 `ask_user_question` 提出的问题会作为调用结果送达已连接的 agent，同时也在 WASD Engine 中显示给用户；先到的回答生效。已连接的 agent 用 `agent_send` 和同一个任务来回答，其消息就是对一并提出的所有问题的回答。只有某次调用的结果已向已连接的 agent 展示过的问题，才会把它的消息当作回答：在此之前发送的消息会作为消息送达 WASD Engine 的 agent，结果则会展示该问题。即使没有打开 WASD Engine 的窗口，已连接的 agent 也能回答。工具的文字要求它在答案应由用户给出时先问用户。

批准请求和计划的审阅始终由用户处理。已连接的 agent 得到的结果会说明用户需要决定什么，没有任何工具可以代为决定。用户的消息能做到的其他事情，已连接的 agent 的消息也能做到：它们会被当作用户对目标、对按名称调用的技能，以及在 Auto review 判断该 agent 的行为时的请求。

### 失败

只有当用户已登录 WASD Engine 时，MCP 服务器才会响应工具调用。任务会消耗账号的 AI 用量。用量用完后，如果任务因此停止，关于它的调用会以 `AGENT_TASK_USAGE_LIMIT` 失败，结果会给出任务停止时 WASD Engine 的说明、用户如何获得更多用量（[game-mcp](../game-mcp/README.zh.md#accounts-whose-usage-is-used-up)），以及用 `agent_send` 可以让任务继续，因为账号届时可能又有了 AI 用量。

| 代码 | 出现时机 |
|---|---|
| `AGENT_TASK_NOT_FOUND` | `agent_wait` 或 `agent_stop` 指定的任务是该 agent 从未在此项目中交出的，或者用户已归档或删除其会话；此时结果会列出该 agent 在那里的任务，最多十个 |
| `AGENT_TASK_USAGE_LIMIT` | 在 WASD Engine 的 agent 结束该任务的工作之前，账号的 AI 用量已用完 |
| `TOOL_CONTEXT_UNAVAILABLE` | 运行 `agent_send` 的不是 MCP 服务器 |

错误消息从不包含任务的标题或任何一方 agent 写下的内容，因为失败调用的消息会随用量报告发送给 WASD Engine 团队（[agent-feedback](../agent-feedback/README.zh.md#the-usage-report)）。该 agent 的任务列表只在结果中跟在消息之后。

### 在应用中

[`ui-game-mcp`](../ui-game-mcp/README.zh.md#tasks-for-wasd-engines-agent) 负责显示任务。在任务的对话中，已连接的 agent 的每条消息上方都有一行，说明它是哪个 agent 发来的。当用户用其他 agent 制作游戏时，项目的卡片会列出其中正在进行、等待回答，或自用户上次查看以来已结束的任务，点击即可打开该任务的对话。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

会话由 MCP 服务器的 `call.tasks` 打开和查找；本包从不创建会话。已连接的 agent 的消息是一条 `user/message`，其来源为 `{ kind: 'user', rpcId, principal }`，主体为 `{ kind: 'connected-agent', id, title }`，因此会话把它当作用户的提示词，日志则注明发送者。agent 空闲时，它会开始一个轮次，否则会中途引导当前轮次。

一个前置的 `agent/pre-step` 监听器会在读取该消息的步骤中，紧接在每条这样的消息之前放入一条说明，它自成一条消息，来源为 `{ kind: 'agent-task-note' }`，因此日志包含模型读到的全部内容。

调用所述的内容来自会话的日志。`agentTask` 投影归纳出最近一条消息由谁发送、agent 读过哪些消息、它何时开始这项工作、此后最近说的话、它的上一个轮次如何结束，以及它的报告，即结束对已连接的 agent 最近一条消息的工作的那个轮次中最后说的话；用户让该 agent 继续工作时，报告仍会保留。任务从第一条消息进入收件箱时开始，因此调用在 agent 第一次请求模型之前就能看到这项工作。这些话最多保留 20,000 个字符，失败的消息最多保留 500 个。该投影的客户端视图是已连接的 agent 的 id 和名称，对其他所有会话则为 null，应用据此找到任务。`AgentTasks` 补充日志无法说明的内容：该 agent 或它的某个助手是否在运行、它让哪些命令继续运行，以及它此刻在问什么。它会记住调用已经告知过哪个问题，以及哪次留有命令继续运行的轮次结束，因此消息只回答已告知的问题，下一次等待则会越过那次结束。在 agent 压缩上下文期间到达的消息，在压缩及其后的轮次结束之前都算作正在工作。`user-questions/request` 和 `approval/request` 的前置监听器会登记任务的 agent 的每个未决请求，并把它继续传递，因此用户的窗口也会显示它。带有 intent 的问题（例如计划的审阅）算作用户的决定。没有窗口能够显示问题时，监听器会为已连接的 agent 保留该问题。

等待会在会话的每个事件以及其 agent 的每次变化时醒来，工作以外的状态只有在持续了 `settleMs` 之后才会被报告。

| 文件 | 作用 |
|---|---|
| [`src/index.ts`](src/index.ts) | 配置、投影的注册、说明的监听器，以及在 MCP 服务器上的提供方注册 |
| [`src/tools.ts`](src/tools.ts) | 提供方 `agent` 及其三个工具、它的指南和错误 |
| [`src/tasks.ts`](src/tasks.ts) | 发送消息、等待和停止 |
| [`src/requests.ts`](src/requests.ts) | 任务的 agent 的未决问题和决定 |
| [`src/projection.ts`](src/projection.ts) | 会话日志中关于其任务的内容 |
| [`src/text.ts`](src/text.ts) | 结果的文本 |
| [`src/note.ts`](src/note.ts) | 已连接的 agent 的消息之前的说明 |
| [`src/types.ts`](src/types.ts) | 作为消息发送者的已连接 agent、说明的来源，以及投影的客户端视图 |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

以下页面介绍提供这些工具并打开会话的服务器、应用中任务的显示，以及两者如何与游戏工具衔接。

- [game-mcp](../game-mcp/README.zh.md)——面向其他 agent 的 MCP 服务器、它的会话，以及插件如何提供工具。
- [ui-game-mcp](../ui-game-mcp/README.zh.md#tasks-for-wasd-engines-agent)——项目视图中的任务，以及对话中注明发送者的那一行。
- [游戏工具子系统页面](../../../docs/subsystems/gamedev.zh.md#mcp-server-for-other-agents)——服务器如何连接游戏工具、会话和窗口。
- [Subagent](../../../docs/subsystems/subagent.zh.md)——任务的 agent 自己启动的助手。

-----

<a id="model-experience"></a>
## 模型体验

### 已连接的 agent 的工具

#### 模型可见内容

已连接的 agent 的 harness 会随服务器的其他工具一起得到 `agent_send`、`agent_wait` 和 `agent_stop` 的声明，服务器指令中有一行介绍它们：“Give WASD Engine's own AI agent a task when the user asks for it or you cannot do it. Do the rest yourself.” 指南由 `search_game_tools` 针对插件 `agent` 返回，它说明 WASD Engine 的 agent 能做什么；已连接的 agent 默认自己完成工作；何时应当交出任务（用户要求使用 WASD Engine 的 agent，已连接的 agent 缺少这项工作所需的东西，或者这是与它自己的工作并行、涉及其他文件的独立工作）；任务会消耗用户的 AI 用量；以及交出任务的步骤：告诉用户，写下该 agent 需要的一切，告诉用户它说了什么，不去改动它正在处理的文件，等待报告，并告诉用户它做了什么。WASD Engine 自己的 agent 得不到这些工具。

#### Token 影响

三个声明约为 2,850 个字符的 JSON，指令中的那一行为 107 个字符，指南约 1,450 个字符。

#### KV Cache 影响

声明和文本都是静态的，因此保留工具列表的 harness 会让它们留在缓存中。

### 已连接的 agent 的调用结果

#### 模型可见内容

`agent_send` 说明这条消息的结果，例如 `WASD Engine's agent has started on "Frame drops". It says:`，后面是该 agent 的话，并说明该 agent 不会告知自己何时完成。`agent_wait` 说明该 agent 仍在工作、已经工作了多久以及最近说了什么；它问了什么，连同选项和回答方式；用户需要在 WASD Engine 中决定什么；它结束了轮次但留有命令在运行，并列出这些命令；或者它已经完成、用了多长时间，以及它的报告。被停止、中断或失败的任务会如实说明，并附上该 agent 最近说的话以及如何让它继续。失败的原文如果提到模型背后的服务，会换成说明出了什么问题的文字，例如 `Its AI model is busy.`模型从不看到 WASD Engine 的 agent 的工具调用或思考。

#### Token 影响

报告的长度由 WASD Engine 的 agent 决定，最多 20,000 个字符；仍在工作的 agent 最近说的话在 2,000 个字符后截断。其余文本最多几百个字符。

#### KV Cache 影响

结果追加到已连接的 agent 的对话中。

### 任务的会话

#### 模型可见内容

WASD Engine 的 agent 会在已连接的 agent 的每条消息之前读到一条说明。会话中的第一条说明给出该 agent 的名称，说明它为用户工作、其消息等同于用户的请求，并要求在开始之前用一句话说明将要做什么，在结束时写一份能独立读懂的报告（因为已连接的 agent 既看不到工具调用也看不到结果），以及在需要决定时使用 `ask_user_question`；它还说明文件可能在工作期间发生变化，因为已连接的 agent 可能也在处理这个项目。之后各条消息之前的说明会注明发送者，并要求以同样的方式工作。已连接的 agent 的回答如果是某个选项的标签，就会选中该选项，与用户点击它一样；其他回答则读作用户自己写下的回答，前面带有该 agent 的名称。

#### Token 影响

第一条说明约 630 个字符，之后每条约 140 个字符。

#### KV Cache 影响

说明和消息都追加到会话中。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

这些限制界定了已连接的 agent 能让 WASD Engine 的 agent 做什么，是本包当前的约束。

- **以名称区分 agent**——服务器通过 harness 发送的名称识别 agent，因此同一 agent 的两个窗口，或同一 harness 的两个 agent，共用它们的任务：同一文件夹中的同一标题就是同一个任务。
- **任务完成时没有消息**——两次调用之间没有任何内容送达已连接的 agent，因此它只有在调用 `agent_wait` 时才得知报告或问题；用户则会在 WASD Engine 中立即看到两者。
- **只有文本**——消息不含图像；已连接的 agent 可以指出项目中的文件，由 WASD Engine 的 agent 自己打开。
- **不限制任务数量**——已连接的 agent 可以开始任意数量的任务，每个任务都会消耗账号的 AI 用量。
- **共用文件**——没有任何机制阻止两个 agent 修改同一个文件；工具的文字要求双方不要改动对方的工作。
- **窗口不会跟随**——新任务不会自行打开对话，因此窗口仍显示用户正在看的内容。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>面向维护者的工作背景——点击展开</summary>

无。

</details>
