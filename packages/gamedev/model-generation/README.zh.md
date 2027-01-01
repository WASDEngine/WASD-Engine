---
description: "面向 agent（智能体）的 3D 模型生成：每个会话和 WASD Engine 的 MCP 服务器都提供 model_generate 工具，根据图像中的物体制作带贴图的 3D 模型，并以 .glb 文件保存到游戏项目中，可以等待模型完成，也可以留给之后的调用；模型由 WASD Engine API 用 Kandinsky3D 制作，费用计入已登录账号的套餐。"
kind: "package-reference"
---

# @deepseek-ai/dsh-model-generation

[English](README.md) | 中文

## 概述

3D 模型生成插件让 agent（智能体）制作少数难以用基本形状搭建的模型，例如生物和装饰繁复的道具。工具用一张物体位于透明背景上的图像，在约十分钟内制作带贴图的 3D 模型，并以 `.glb` 文件保存到游戏项目中。WASD Engine 自己的服务器用 Kandinsky3D 制作模型，费用计入账号的套餐。通过 WASD Engine 的 MCP 服务器连接的 agent 获得同样的工具。用户在「设置 › 通用」中开启「3D 模型」之前，它是关闭的。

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

WASDEngine 覆盖层 [`game-tools.cordis.patch.yml`](../../bundle/web-app/wasdengine/game-tools.cordis.patch.yml) 把 `model-generation` 行插入每个 Web 和 Desktop 配置，并带上 WASDEngine API 源（与 [`gateway.cordis.patch.yml`](../../bundle/base/wasdengine/gateway.cordis.patch.yml) 中账号登录的 `inferenceOrigin` 使用同一个表达式）：

```yaml
- id: model-generation
  name: '@deepseek-ai/dsh-model-generation'
  config:
    apiOrigin: !!js >-
      ctx.get('launchEnvironment')?.getFrom('WASDENGINE_ORIGIN', ['process', 'user-env'])?.value || 'https://api.wasdengine.com'
```

3D 模型在用户开启之前是关闭的：`enabled` 的初始值为 false，它的开关是「设置 › 通用」中的**3D 模型**（[`ui-game-tools`](../ui-game-tools/README.zh.md#ai-models)）。插件在运行时跟随该开关。开启时，每个会话都有这个工具，有 [`@deepseek-ai/dsh-game-mcp`](../game-mcp/README.zh.md) 的 `gameMcp` 服务时，每个连接的 agent 也有；关闭时两者都没有，调用它会在发出任何请求之前失败，而已经在制作模型的调用会把模型做完。只有用户按过该开关，配置补丁才会包含 `enabled`，因此把 [`src/index.ts`](src/index.ts) 中的默认值改为 true 的版本会为其他所有人开启 3D 模型。激活时不发出任何请求。插件需要 `tools` 和 `workingDirectory` 服务；每次调用读取 `deepseekAccount` 服务的账号令牌。

| 字段 | 默认值 | 含义 |
|---|---|---|
| `enabled` | `false` | agent 是否拥有该工具；更改在插件运行时生效 |
| `apiOrigin` | `https://api.wasdengine.com` | WASD Engine API 的源；账号登录只向其 `inferenceOrigin` 发放令牌，因此两者必须一致 |
| `waitMs` | `3600000` | 一次调用等待其模型的最长时间，包括模型排队等待的时间；之后调用还有 5 分钟来保存模型 |
| `pollIntervalMs` | `5000` | 两次查看正在制作的模型之间的时间，也是下载失败后重试之前的时间 |
| `busyPauseMs` | `20000` | 账号正在制作的模型已达 API 允许的数量时，等待中的调用再次尝试启动模型之前的时间；每次尝试都会发送图像 |

### 工具

`model_generate` 接受 `image`（制作新模型）或 `task_id`（之前的调用启动的模型）。

| 参数 | 含义 |
|---|---|
| `image` | 透明背景上的物体。方向正确、较长边不超过 2048 像素且不超过 7 MiB 的 PNG 或 WebP 文件原样发送；其他带 alpha 通道的图像会先转正、缩小到限制之内，再以 PNG 发送，仍然过大时以 WebP 发送 |
| `path` | 要写入的 `.glb` 文件；只有 `wait: false` 的调用可以省略 |
| `faces` | 模型的三角面数上限，从 1,000 到 100,000；省略时为 30,000 |
| `height` | 模型的高度，以米为单位，从 0.01 到 1,000；省略时最长边为 1 米 |
| `wait` | 调用是否等到模型完成并保存它，默认等待 |
| `task_id` | 之前调用的模型，即其结果写明的 id |
| `replace` | 覆盖 `path` 处已有的文件 |

等待的调用在启动模型之前先占用路径，在新路径上放一个空文件，因此不会有两次调用为同一个路径付费；模型没有保存时会放弃该路径。`wait: false` 的调用启动模型，或查看它的进度，并立即返回其 `task_id`；模型已经完成且调用写明了路径时，会直接保存。之后带有 `task_id` 的调用等待模型完成并保存它，不会重新制作，也不会再次计费。API 保留任务一周。

文件包含一个网格，带颜色、粗糙度和金属度贴图，没有骨骼。模型立在原点处的地面上，正面朝向 +Z，即 glTF 的正面。

### 价格与账号

WASD Engine API 按 WASD Engine 为制作它的模型定的价格，把每个完成的 3D 模型计入账号套餐的 AI 用量一次，无论是否有调用保存它。未能制作或被取消的模型不产生费用，再次查看或再次下载也不产生费用。当 WASD Engine 没有服务器制作 3D 模型，或没有服务器能在约半小时内开始时，API 会立即拒绝启动，不产生费用，并说明改用其他方式制作模型。

<a id="plugin-icon"></a>
### 插件图标

本包的行关闭或启动失败时，插件页面的“游戏工具”标签页（[`ui-game-tools`](../ui-game-tools/README.zh.md)）以 Kandinsky3D 之名列出本包，并显示 `package.json` 的 `icon` 字段指定的 [`icon.svg`](icon.svg)：一个为 WASD Engine 绘制的立方体。Kandinsky3D 的许可证 Apache License 2.0 不授予商标使用权，因此图标不含其制作者的任何标志。WASD Engine 与 [Kandinsky3D](https://github.com/ai-forever/Kandinsky3D) 的制作者没有关联，也不是由其制作或认可的。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

启动对应向 `apiOrigin` 上的 `POST /v1/3d/generate` 发送的一个 JSON 对象：以 `{ mime_type, data }` 表示且文件为 base64 的 `image`、`faces`，以及调用写明高度时的 `height`；其 `x-dsh-auth-token` 请求头中带有 `deepseekAccount.resolveRequestCredential` 为该 URL 发放的令牌，且从不跟随重定向。`GET /v1/3d/tasks/<id>` 说明任务的进度，`DELETE /v1/3d/tasks/<id>` 取消任务。每个应答都描述任务：`task_id`、制作它的 `model` 的 id、`status`（`queued`、`running`、`success` 或 `failed`）、以百分比表示的 `progress`，以及任务结束后的 `error` 或 `file`：一个一小时内有效、无需令牌的链接（因此客户端不会把令牌发送到那里）、文件大小，以及客户端会核对的 SHA-256。没有描述这种任务的应答，或既不是 `https` 也不是本机回环地址的链接，都会被拒绝。客户端为启动的应答等待 300 秒，为其他应答等待 30 秒。

调用等待期间，连续最多五次查看可以因暂时的原因失败（连接失败，或 API 返回 429 或 5xx），下载最多尝试三次，每次使用新的链接。启动遇到 429 时，等待的调用会在 `busyPauseMs` 之后重试，不等待的调用会立即转达；启动被拒绝的其他情况都以 API 自己的措辞转达。不影响任务的失败，例如 `waitMs` 结束、下载超过 5 分钟或文件无法写入，会在消息末尾写明之后用来保存模型的 `model_generate` 调用。被取消的调用会取消它启动的任务，启动的应答尚未到达时最多为此等待 5 秒；它只是接手的任务则保持原样。

失败的调用以 `ModelGenerationError` 结束，其代码说明失败的原因：在发送任何内容之前的 `MODEL3D_REFUSED`，以及 `MODEL3D_ACCOUNT`、`MODEL3D_USAGE_LIMIT`、`MODEL3D_BUSY`、`MODEL3D_UNAVAILABLE`、`MODEL3D_REQUEST`、`MODEL3D_FAILED`、`MODEL3D_UNFINISHED` 或 `MODEL3D_NOT_SAVED`。任何消息都不会写出文件的链接，因为链接本身就带有访问权限。结果的展示元数据写明制作已保存文件的模型的 id，供游戏的制作名单读取。

| 文件 | 作用 |
|---|---|
| [`src/index.ts`](src/index.ts) | 配置、账号令牌，以及开启时会话和连接的 agent 的工具 |
| [`src/api.ts`](src/api.ts) | API 客户端：启动、查看和取消任务，下载文件，以及每种失败的措辞 |
| [`src/call.ts`](src/call.ts) | 参数，以及把调用参数转为调用的要求、或在发送任何内容之前拒绝调用的步骤 |
| [`src/image.ts`](src/image.ts) | 把图像调整为 API 接受的形式 |
| [`src/run.ts`](src/run.ts) | 启动、等待、保存和取消 |
| [`src/glb.ts`](src/glb.ts) | 从文件中读取完成模型的三角面数和尺寸 |
| [`src/result.ts`](src/result.ts) | 结果值的 schema 和结果文字 |
| [`src/errors.ts`](src/errors.ts) | 工具的错误类及其失败代码 |
| [`src/tools.ts`](src/tools.ts) | 工具定义及其说明 |
| [`src/mcp.ts`](src/mcp.ts) | 面向连接 agent 的工具和提供方指南 |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

以下页面介绍与本工具配合的工具，以及各游戏工具如何衔接。

- [image-generation](../image-generation/README.zh.md)——制作模型所用的图像。
- [blender](../blender/README.zh.md)——用基本形状搭建的模型，以及为这里制作的模型添加骨骼和修改。
- [game-mcp](../game-mcp/README.zh.md)——面向本机 agent 的 MCP 服务器。
- [游戏工具子系统页面](../../../docs/subsystems/gamedev.zh.md)——游戏工具、它们的行和 MCP 服务器。

-----

<a id="model-experience"></a>
## 模型体验

### 工具声明

#### 模型可见内容

3D 模型开启时，会话的 agent 看到 `model_generate`，参数为 `image`、`path`、`faces`、`height`、`wait`、`task_id` 和 `replace`，都不是必填。说明写明了工具的用途，以及哪些内容更适合用 Blender 工具、`game_create_human` 或 `game_create_character` 制作；一个模型约需十分钟，消耗的 AI 用量远多于一张图像，因此只值得用于最重要的少数模型；如何制作能变成好模型的图像；如何在此期间做其他工作；以及文件的内容：一个带贴图的网格，立在原点处的地面上，面朝 +Z，没有骨骼。连接的 agent 看到同样的工具，其中的文件以绝对路径描述，还会在服务器指令中看到提供方的那一行，并在搜索该插件时看到它的指南：指南给出从制作图像到查看完成模型的步骤，并说明服务不可用时改在 Blender 中搭建模型。在结果写明之前，模型看到的文字都不提 Kandinsky3D，因为模型由 API 选择；也不说明一个模型的价格；只有账号的 AI 用量用完时的失败才要求 agent 告诉用户如何获得更多用量。

#### Token 影响

会话的声明约为 2,800 个字符的 JSON：1,408 个字符的说明和约 1,300 个字符的参数。提供方的一行为 MCP 服务器的说明增加约 60 个字符，它的指南约 1,200 个字符，出现在 `plugin` 为 `model` 的 `search_game_tools` 结果中。

#### KV Cache 影响

声明是静态的，因此保留在缓存的工具前缀中。开启或关闭 3D 模型也会改变运行中会话的工具，因此每个会话的下一次请求会有一次缓存未命中。

### 工具结果

#### 模型可见内容

已保存模型的结果是一行文字：文件及其大小、是否替换了文件、制作它的模型、三角面数、以米为单位的宽、高和深、模型的摆放方式，以及使用前先用 `asset_view` 查看。不等待的调用得到模型的 `task_id`、模型的进度和用来保存它的调用。失败时会说明要修改什么或请谁处理：超出范围的参数、已存在的路径、缺失或没有透明背景的图像、API 认为过小的物体、不可用的服务、用完的套餐，或已退出登录的应用；模型仍在制作时，还会写明之后用来保存它的调用。

#### Token 影响

每个结果约 200 到 350 个字符。

#### KV Cache 影响

在会话中只追加。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

这些限制界定了工具提供的能力，是本包当前的约束。

- **只接受图像，不接受文字**——Kandinsky3D 只根据图像制作模型，因此 agent 要先制作或找到透明背景的图像；工具不会把物体从周围环境中抠出来。
- **只有一个视角**——模型从一侧看到物体，其余各面由它自行补全；API 每个模型只接受一张图像。
- **一个网格，没有部件或骨骼**——会打开的门或会走路的生物，需要在 Blender 中制作部件或骨骼；[游戏扩展](../game-addons/README.zh.md)的 `game_create_character` 会制作带骨骼的直立角色。
- **没有细节层次**——文件包含一个最多 `faces` 个三角面的网格；在远处显示它的游戏要自行制作更小的版本。
- **结果中没有图片**——agent 用 `asset_view` 查看模型。
- **通用会话行**——Web UI 在通用工具行中显示工具调用。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>面向维护者的工作背景——点击展开</summary>

API 接受一张图像、`faces` 和 `height`，不接受请求指定的模型，并在应答中写明制作该文件的模型。API 自行检查图像，在模型完成后才计费，并把文件保留一周，因此丢失了模型的调用可以凭任务取回它。Kandinsky3D 自身的输出正面朝向 +X；API 的文件正面朝向 +Z，立在原点处的地面上，并且已经具有请求的高度。工具报告的三角形数量和尺寸读取自文件的 accessor，而不是取自请求。

</details>
