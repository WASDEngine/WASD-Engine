---
description: "agent（智能体）告诉 WASD Engine 团队的内容：每个会话和 WASD Engine 的 MCP 服务器都提供 feedback_send 工具，用于发送关于 WASD Engine 的反馈，不含用户的主文件夹、账户名、电子邮件地址或机密；用量报告统计 agent 调用 WASD Engine 每个工具的频率，附上少量经过清理的失败调用消息，并列出 agent 可以使用的游戏引擎和计算机的硬件，可在设置中关闭；两者都以已登录账号的身份发送到 WASD Engine 网站。"
kind: "package-reference"
---

# @deepseek-ai/dsh-agent-feedback

[English](README.md) | 中文

## 概述

agent 反馈插件让 agent（智能体）告诉 WASD Engine 团队是什么妨碍了它们：`feedback_send` 供会话和通过 WASD Engine 的 MCP 服务器连接的 agent 使用，发送缺陷、缺失的功能、令人困惑之处或建议。插件还统计 agent 调用 WASD Engine 工具的次数，附上少量失败调用的消息，并把对用户自己的 MCP 服务器的调用合为一个不含名称的总数；除非在设置中关闭报告，否则插件会报告这些次数，以及 agent 可以使用的游戏引擎和计算机的硬件。两者都发送到已登录账号的 WASD Engine 网站，发送前会去掉用户的主文件夹、账户名、电子邮件地址和机密。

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

WASDEngine 覆盖层 [`telemetry.cordis.patch.yml`](../../bundle/web-app/wasdengine/telemetry.cordis.patch.yml) 把 `agent-feedback` 行插入每个 Web 和 Desktop 配置，并带上 Desktop 应用为其 Host 设置的版本：

```yaml
- id: agent-feedback
  name: '@deepseek-ai/dsh-agent-feedback'
  config:
    appVersion: !!js process.env.DSH_CLIENT_VERSION ?? ''
```

插件页面以“智能体反馈”之名列出这一行，其开关会在配置补丁中写入 `- id: agent-feedback` 和 `disabled: true` 来关闭它，这会同时停止工具和用量报告。设置 › 通用中的**发送工具使用报告**由 [`ui-game-tools`](../ui-game-tools/README.zh.md) 在 Host 提供这一行时添加，它通过设置表单写入该行的 `usageReports`，只关闭或打开用量报告；`feedback_send` 保留。插件需要 `tools` 服务。每次请求从 `deepseekAccount` 服务的 `getPlatformSession()` 读取账号的网站和令牌；在有 [`@deepseek-ai/dsh-game-mcp`](../game-mcp/README.zh.md) 的 `gameMcp` 服务时，插件把工具提供给连接的 agent，并统计它们的调用。[`@deepseek-ai/dsh-game-engines`](../game-engines/README.zh.md) 的 `gameEngines` 服务告诉它 agent 可以使用哪些游戏引擎。

| 字段 | 默认值 | 含义 |
|---|---|---|
| `usageReports` | `true` | 统计 agent 的 MCP 工具调用，并报告这些调用、agent 可以使用的游戏引擎和计算机的硬件；这是设置开关在应用运行时修改的实时字段：`false` 时不统计任何调用，在下一个报告时间丢弃已有的计数，不发送任何内容，`feedback_send` 保留 |
| `reportIntervalMs` | `60000` | 两次用量报告之间的时间；只有自上次报告以来统计到调用时才发送报告，只有网站还没有当前的游戏引擎时才发送它们，只有到了该报告硬件的时间才发送硬件 |
| `hardwareIntervalMs` | `86400000` | 经过这段时间后，再次为一个登录报告硬件，因为可用存储空间会变化 |
| `requestTimeoutMs` | `15000` | 对网站的单次请求的时间限制 |
| `finalReportTimeoutMs` | `3000` | 插件停止时（例如应用退出时）发送的最后一次用量报告的时间限制 |
| `appVersion` | 空 | 反馈中注明的应用版本；网站会拒绝的版本会被记入日志并省略 |

### 反馈工具

`feedback_send` 接受 `kind`，取值为 `bug`、`missing_feature`、`confusing` 和 `suggestion` 之一；`message`，最多 4,000 个字符，保留换行；以及 `about`，即反馈涉及的工具或 WASD Engine 的部分，最多 120 个字符。一次调用向网站源上的 `POST /api/v1/feedback` 发送一个 JSON 对象，`x-dsh-auth-token` 中带有账号令牌：内容为去除首尾空白的三个参数、agent、模型、应用版本，以及 Node 命名的操作系统，例如 `darwin`。会话的调用注明 WASD Engine 自己的 agent `wasd-engine`，以及会话所用模型的显示名称（取自模型服务的描述，否则为模型 id）。发送之前，`message` 和 `about` 会去掉能识别用户或可能解锁账号的内容（`src/scrub.ts`）：主文件夹变为 `~`，两种斜杠都识别，在 macOS 和 Windows 上不区分大小写，并且也识别百分号编码的形式、按 JSON、shell、Python 或 Git 转义的形式、Windows 给它的短名称形式（例如 `C:\Users\ADALOV~1`），以及 agent 以它命名文件夹时使用的短横线形式（例如 `-Users-ada-Games`）；作为完整单词出现的账户名，以及路径中作为主文件夹出现的任何账户的名称（例如 `/home/bob/Games`），变为 `<user>`，除非它是 `user` 或 `admin` 这类通用名称；任何文字的电子邮件地址变为 `<email>`；私钥块、JSON Web Token、具有已知形式的密钥和令牌（例如 `sk-`、`ghp_`、`AKIA` 和 `AIza`）、`password`、`token` 或 `api_key` 后跟 `:` 或 `=` 的值、网址（包括百分号编码的网址）中的用户名和密码、`Bearer` 和 `Basic` 凭据、32 位以上的十六进制串，以及大多数字符都在字母和数字类别间切换的长串，都变为 `<redacted>`。

通过 WASD Engine 的 MCP 服务器连接的 agent 在提供方 `feedback`（标题为 Feedback）下获得该工具，无需会话。它们看到的工具列表增加了 `model`，即该 agent 所用 AI 模型的完整名称（不是它所在的应用），并省略 `agent_id` 和 `agent_title`：提供方的 `prepare` 会用服务器识别出的客户端（例如 `claude-code` 和 Claude Code）设置这两个参数，覆盖调用传入的任何值。WASD Engine 未登录时，服务器拒绝每次调用。

结果说明发送了什么以及团队会阅读但不会回复，有内容被替换时也会说明，然后列出网站收到的每个字段：类型、涉及内容、agent、模型、应用版本、平台，以及发送的消息。未发送任何内容的调用会说明原因和应对办法：超出范围的参数、应用未登录、网站不再接受的登录、网站自己的拒绝消息（例如一天内反馈过多），或网站没有响应。

<a id="the-usage-report"></a>
### 用量报告

在 `usageReports` 打开时，插件统计会话 agent 每次完成的工具调用，以及 WASD Engine 的 MCP 服务器通过 `game-mcp/tool-result` 报告的每次调用。当 `gameMcp.toolOwner()` 找到提供该工具的提供方时，会话的调用计入该提供方，并使用连接 agent 所用的工具名，因此会话的 `mcp__wasd_blender__execute_python` 计为 Blender 的 `blender_execute_python`。没有提供方提供、名为 `mcp__<server>__<tool>` 的工具属于用户添加的 MCP 服务器，所有这类调用都计入同一个键：服务器 `added-mcp-servers`（标题为 MCP servers the user added）和工具 `all-tools`，因此报告绝不会说出这类服务器或其工具的名称。其他工具（例如读取文件）不计数。连接 agent 的调用计入其提供方和客户端。

每个计数是一个键，即谁调用了哪个服务器的哪个工具，带有调用次数、失败次数，以及按失败代码分列的失败次数。会话的失败计入其结果错误信息中的代码（抛出的 `HarnessError` 会给出该代码），连接 agent 的失败计入其 `game-mcp/tool-result` 的 `errorCode`；没有代码的失败，或者代码不在 [`src/failures.ts`](src/failures.ts) 封闭列表中的失败，计为 `other`，因此报告绝不会带有失败的类名或其他代码。该列表收录工具抛出的代码：harness 的代码，例如 `INVALID_ARGS` 和 `TOOL_TIMEOUT`；MCP 客户端的代码，例如 `MCP_TOOL_ERROR`；Blender 服务器的 worker 代码，例如 `WORKER_EXITED`、`WORKER_TIMEOUT` 和 `LOW_MEMORY`，该服务器在错误结果中给出这些代码；`SCRIPT_ERROR`，表示 agent 自己的脚本或代码抛出的异常；以及游戏工具自己的代码，例如 `GODOT_TOO_MANY_RUNS`、`GODOT_NOT_RESPONDING`、`IMAGE_USAGE_LIMIT` 和 `ELEVENLABS_BUSY`。一个计数最多列出 8 个代码：除 `other` 外已列出 7 个时，其他代码的失败计为 `other`。被取消的调用不算失败：会话中代码为 `ABORTED` 的结果，或者连接 agent 的 `game-mcp/tool-result` 标明 `cancelled` 的调用（例如调用结束前 agent 的请求已关闭）。在工具运行前就被取消的调用不计数。插件每隔 `reportIntervalMs` 把计数发送到 `POST /api/v1/tool-usage`，停止时再发送一次。计数属于统计它们时的登录，插件在账号登录服务启动时以及每次报告时读取登录：如果届时应用已登录到另一个账号或重新登录过，或者计数是在未登录时统计的，这些计数会被丢弃，绝不会发送给当前登录的账号。网站以后可能接受的计数会留到下一次报告：未登录、没有网络，或网站返回 401、429 或 5xx 时。网站以过大（413）为由拒绝的报告（早于失败消息的网站可能如此）会不带失败消息再发送一次。网站原样拒绝的计数（例如等候名单上的账号的计数）会被丢弃。一次报告最多包含 500 个键，即网站一次接受的上限；在报告发送之前，其他工具的调用不计数，插件每次遇到这种情况时记录一次日志。

游戏工具的计数还带有其失败调用的不同消息，最多 3 条，每条带有其代码以及给出它的失败调用次数；一次报告最多 25 条，超出时，新消息对应的失败照常计数，但不带消息。会话的消息是其结果的错误消息，连接 agent 的消息是其 `game-mcp/tool-result` 的 `errorMessage`：即准备或运行调用时抛出的错误的消息，或者说明工具的时限结束了调用。计数收下消息之前，消息会去掉终端转义序列和其他控制字符、连续一个以上的空行，以及 `feedback_send` 从反馈中去掉的内容：主文件夹、账户名、电子邮件地址和机密。超过 4,000 个字符的消息保留开头和结尾，中间以 `…` 隔开（[`src/messages.ts`](src/messages.ts)）。用户添加的 MCP 服务器的总数不带消息，被取消的调用也没有消息。

插件每隔 `reportIntervalMs` 还会通过 `ctx.gameEngines.usable()` 查看 agent 可以使用的游戏引擎，即用户用来制作游戏且已就绪的引擎，因此报告绝不会列出用户只为其他用途安装的引擎。它把这些引擎和操作系统发送到 `POST /api/v1/tool-usage`，与计数分开报告：每次运行中对每个登录发送一次，改变时再次发送；网站为每种操作系统保存最后一次的内容。网站以后可能接受的报告会像计数那样在下一个报告时间再次发送；网站拒绝的报告（早于这种报告的网站会拒绝它）在引擎改变或应用重新启动之前不再发送。没有 `gameEngines` 服务时，插件不报告任何引擎。

为了让 WASD Engine 团队了解 WASD Engine 运行在哪些计算机上，插件还把计算机的硬件发送到 `POST /api/v1/tool-usage`，单独作为一份报告：每次运行中对每个登录在第一个报告时间发送一次，并在网站接受或拒绝上一份报告的 `hardwareIntervalMs` 之后再次发送。报告包含操作系统、处理器、图形处理器、内存字节数，以及用户主文件夹所在磁盘的大小和可用字节数，全部取自操作系统给出的内容（[`src/hardware.ts`](src/hardware.ts)）；还包含安装的随机 id，每次登录都会把它告诉网站，网站据此区分同一账号的各台计算机；没有该 id 时，插件不报告硬件。图形处理器在 macOS 上来自 `system_profiler`，在 Windows 上来自 PowerShell 的 `Win32_VideoController`，自有内存最多的排在最前，不含驱动程序和远程桌面的虚拟显示器，每次运行只查询一次。在 macOS 上，可用字节数包括 macOS 在需要时会自行释放的空间，与访达的算法相同，由 `osascript` 查询。这些程序不打开窗口，每个最多运行 20 秒；报告省略程序没有给出的内容，网站则保留此前已知的值。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

请求发往 `getPlatformSession()` 的源，即账号登录的 `platformOrigin`，从不跟随重定向，并在 `requestTimeoutMs` 后结束。用量报告的请求体为 `{ calls: [{ connected, agent, agent_title, custom, server, server_title, tool, calls, errors, failures, failure_messages }] }`，其中 `failures` 把代码映射到次数，例如 `{ "SCRIPT_ERROR": 2, "other": 1 }`，没有失败的计数则为空；`failure_messages` 列出消息，例如 `[{ "code": "SCRIPT_ERROR", "message": "NameError: name 'player' is not defined", "count": 2 }]`。游戏引擎的报告为 `{ calls: [], engines: { platform, installed } }`，带有 Node 命名的操作系统和各引擎的 id，例如 `{ "platform": "darwin", "installed": ["godot"] }`。硬件的报告为 `{ calls: [], hardware: { platform, computer, cpu, gpus, memory_bytes, storage_bytes, storage_free_bytes } }`，例如 `{ "platform": "darwin", "computer": "8f14e45f-ceea-467f-a8d5-2f1f0c6a4b1e", "cpu": "Apple M4", "gpus": ["Apple M4"], "memory_bytes": 17179869184, "storage_bytes": 494384795648, "storage_free_bytes": 212300000000 }`，省略操作系统没有给出的成员。登录通过网站源和账号令牌的 SHA-256 指纹区分，该指纹从不发送，也不记入日志。报告从不重叠：每次报告都等待前一次结束，因此插件停止时的最后一次报告会先结束正在发送的报告（其计数会退回），然后一并发送全部计数。定时器和最后一次报告运行在一个注入 `deepseekAccount` 的 fiber 中，并通过注入的服务读取登录信息：作为登录服务的依赖方，整个 Host 停止时该 fiber 先于登录服务停止，而且在其停止过程中注入的服务仍可应答，此时 `ctx.get()` 已经找不到该服务。

| 文件 | 作用 |
|---|---|
| [`src/index.ts`](src/index.ts) | 配置、账号的网站、工具注册、游戏 MCP 提供方，以及用量报告的监听器和定时器 |
| [`src/api.ts`](src/api.ts) | 网站客户端，以及未发送反馈时的措辞 |
| [`src/tools.ts`](src/tools.ts) | 两种调用方的工具定义、参数检查和结果文本 |
| [`src/mcp.ts`](src/mcp.ts) | 面向连接 agent 的工具、提供给它们的参数结构和提供方说明 |
| [`src/usage.ts`](src/usage.ts) | 哪些调用计数，以及两次报告之间的计数和它们所属的登录 |
| [`src/engines.ts`](src/engines.ts) | 网站何时需要 agent 可以使用的游戏引擎 |
| [`src/hardware.ts`](src/hardware.ts) | 操作系统给出的计算机硬件 |
| [`src/hardware-report.ts`](src/hardware-report.ts) | 何时该报告计算机的硬件 |
| [`src/timed-report.ts`](src/timed-report.ts) | 发送引擎和硬件的报告，每种报告同一时间只尝试一次 |
| [`src/failures.ts`](src/failures.ts) | 报告可列出的失败代码的封闭列表，以及其他所有失败所用的 `other` |
| [`src/messages.ts`](src/messages.ts) | 失败调用的消息在报告带上它之前去掉的内容，以及过长消息的截断位置 |
| [`src/scrub.ts`](src/scrub.ts) | 反馈和失败消息在发送前去掉的内容 |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

以下页面介绍把工具提供给其他 agent 的 MCP 服务器，以及接收报告的网站。

- [game-mcp](../game-mcp/README.zh.md)——面向本机 agent 的 MCP 服务器，以及 `toolOwner`。
- [游戏工具子系统页面](../../../docs/subsystems/gamedev.zh.md#agent-feedback)——这一行如何与游戏工具和 MCP 服务器衔接。

-----

<a id="model-experience"></a>
## 模型体验

### 工具声明

#### 模型可见内容

会话的 agent 看到 `feedback_send`，参数为 `kind`、`message` 和 `about`。说明要求在 WASD Engine 本身妨碍 agent 时发送反馈，并说明每种类型的含义，用户要求时也发送；要写清尝试了什么、发生了什么、期望什么，并说出涉及的工具；每个问题只发送一次；除问题所需之外，不包含用户的个人信息、机密和游戏内容；它不用于用户自己游戏中的问题；团队不会回复，因此 agent 应继续完成用户的任务。连接的 agent 看到同样的工具并带有 `model`，还会在服务器指令中看到提供方的那一行，并在搜索该插件时看到它的指南。

#### Token 影响

声明约为 1,400 个字符的 JSON，连接的 agent 的声明带有 `model`，约为 1,700 个字符；提供方的一行为 MCP 服务器的说明增加约 70 个字符，它的指南约 500 个字符，出现在 `plugin` 为 `feedback` 的 `search_game_tools` 结果中。

#### KV Cache 影响

声明是静态的，因此保留在缓存的工具前缀中。用量报告不向任何模型请求添加内容。

### 工具结果

#### 模型可见内容

结果是一句话，注明反馈类型和涉及的内容，说明团队会阅读但不会回复，并要求继续工作；有内容被替换时，另有一句说明被替换的细节；然后是 `What was sent:`，类型、涉及内容、agent、模型、应用版本和平台各占一行，接着是 `message:` 和网站收到的消息。失败时说明为什么没有发送任何内容以及应对办法。

#### Token 影响

结果约 400 个字符，另加发送的消息，最多 4,000 个字符。

#### KV Cache 影响

在会话中只追加。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

这些限制界定了插件提供的能力，是本包当前的约束。

- **没有回复**——团队在 WASD Engine 网站上阅读反馈；之后不会有任何内容送达 agent 或用户。
- **没有确认**——会话的 agent 发送反馈时不询问用户；调用及其参数会显示在会话中，连接 agent 自己的工具可能会先询问其用户。
- **崩溃时丢失调用**——计数在报告发送之前保存在内存中，因此崩溃会丢失自上次报告以来的调用。
- **没有逐次调用的细节**——报告按键保存名称、失败代码、计数和最多三条失败消息，不包含每次调用的时间、参数或耗时；每个键超过三条、每次报告超过 25 条的消息会被省去，消息按其确切文本计数，因此只有数字不同的消息也分开计数。
- **以服务器所见判断取消**——只有服务器上的调用因其中止信号触发而结束时，连接 agent 的调用才算被取消；2025 版协议的客户端以通知取消调用，而该通知到达不了正在运行的调用（[game-mcp](../game-mcp/README.zh.md#known-limitations-and-deferred-work)），因此这样的调用会继续运行，并按其结束方式计数，除非其请求先关闭。
- **没有代码的失败计为 `other`**——工具报告的失败若没有列表中的代码，例如普通 `Error`、不是 `INVALID_ARGS` 的工具自身参数检查，或者 Blender 服务器的 MCP SDK 拒绝参数时的输入检查，都计为 `other`；只有在工具抛出某个代码、且 `src/failures.ts` 和网站都列出它之后，该代码才会出现在报告中。
- **按模式清理**——反馈和失败消息会去掉 `src/scrub.ts` 识别的形式的主文件夹、账户名、电子邮件地址和机密；其他个人信息（例如真实姓名、计算机名称，或出现在其主文件夹路径之外的其他账户的名称）或其他形式的机密会保留在反馈中，除非 agent 按工具说明的要求省去它们，也会保留在失败消息中，失败消息还可能引用游戏的文件和代码。
- **图形处理器以系统列出的为准**——Windows 以 32 位数给出显卡的内存，因此两块都有 4 GB 或更多内存的显卡，任何一块都可能排在最前；在 Linux 上，报告不列出图形处理器。
- **通用会话行**——Web UI 在通用工具行中显示工具调用。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>面向维护者的工作背景——点击展开</summary>

网站按自己的规则校验每个名称，只要有一个条目无效就拒绝整份报告，因此报告只发送 harness 自身产生的名称：提供方 id、游戏引擎的 id、用户自己的服务器所用的固定名称 `added-mcp-servers` 和 `all-tools`、游戏 MCP 服务器的客户端 id，以及 `wasd-engine`。只有处理器和图形处理器的名称来自操作系统；网站接受任意文本作为这些名称，并截断过长的名称。

</details>
