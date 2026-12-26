---
description: "WASD Engine 用户用来制作游戏的引擎：供维护者修改如何在桌面引导、「设置 › 通用」中以及为每款新游戏选择 Godot、Unreal Engine 或两者、所选引擎何时安装、agent 获得哪个引擎的工具，或引擎的插件如何注册其安装方式。"
kind: "package-reference"
---

# @deepseek-ai/dsh-game-engines

[English](README.md) | 中文

## 概述

WASD Engine 不附带任何游戏引擎。用户在桌面引导中选择 Godot、Unreal Engine 或两者，之后可在「设置 › 通用」中更改，并为每款新游戏选一个引擎，选中尚未安装的引擎就会安装它。本插件保存这一选择，让每个所选引擎得到安装，并显示安装的进展，以及只有用户才能完成的事，例如安装 Unreal Engine，或为 WASD Engine 自己的 Unreal Engine 构建版本接受 Epic 的许可条款。每个引擎的插件注册自己的引擎如何安装，并且只在用户用它的引擎制作游戏时才向 agent（智能体）提供它的工具。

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

fork 的 patch 文件 [`game-tools.cordis.patch.yml`](../../bundle/web-app/wasdengine/game-tools.cordis.patch.yml) 把这一行插入每个 Web 与 Desktop profile：

```yaml
- id: game-engines
  name: '@deepseek-ai/dsh-game-engines'
```

窗口读取条目 `game-engines` 的设置，因此这一行要保留这个 id。Host 部分需要 `typert`，保存选择还需要 Settings 服务。

| 选项 | 默认值 | 含义 |
|---|---|---|
| `engines` | 无 | 用户用来制作游戏的引擎：`godot`、`unreal` 或 `both`；用户做出选择之前没有此项或为 `null`。插件把用户的选择写入 profile patch，正在运行的 Host 会应用对它的更改。 |
| `metaHumanCloud` | `false` | 允许 Epic 按需处理自带的 MetaHuman 预设。登录成功后，设置会在 profile 中保存此偏好，不保存 Epic 凭据。 |

只有桌面应用会显示引导。使用其他 Host 时，用户在「设置 › 通用」中选择，或随第一个游戏项目选择；在 profile patch 中写入 `engines: godot`，则无需选择，Host 启动时就会安装 Godot。

### 选择的作用

| 选择 | 会安装的引擎 | agent 获得其工具的引擎 |
|---|---|---|
| 尚未选择 | 不会自动安装任何引擎 | Godot |
| `godot` | Godot | Godot |
| `unreal` | Unreal Engine | Unreal Engine |
| `both` | 两者 | 两者 |

所选引擎缺失或上次安装失败时，会在其插件注册它时（即 Host 每次启动时）以及每次选择改变时安装，用户在此期间可以继续操作。关闭某个引擎会撤回它的工具，但既不会停止正在进行的安装，也不会删除引擎的文件，因此再次打开它不需要重新下载。用户[为新游戏](#the-engine-of-a-new-game)选中的引擎会加入选择。

对于 agent 获得其工具的每个引擎，[应用的工具安装流程](../game-tool-setup/README.zh.md)会在引导和左侧边栏底部把它的安装与其他工具的安装一起显示，并重试失败的安装；出现错误的文件（视图带有 `wrongFile`）之后则不重试，只有用户点击**重试**和 Host 的下一次启动才会再次下载它。引擎在等待只有用户才能完成的事时，它不显示该引擎；在用户做出选择之前，则要等到 agent 的调用安装引擎时才显示。在已经可以运行的引擎旁安装 WASD Engine 的自有构建版本时，只有该引擎的[卡片和设置行](#what-a-state-shows)显示这次安装。

[Godot 插件](../godot/README.zh.md) 下载 Godot 运行时。在搭载 Apple 芯片的 Mac 和 Windows x64 电脑上，用户在 WASD Engine 中接受 Epic 的许可条款后，[Unreal 插件](../unreal/README.zh.md#what-the-user-installs)会在后台安装 WASD Engine 的自有构建版本，其中包含 MetaHuman Creator。在该版本安装完成之前，Unreal 游戏用用户从 Epic Games 安装的引擎运行（如果有）。

<a id="the-introductions-step"></a>
### 引导中的一步

本包填充 slot `settings.account.onboarding.engines`，[桌面引导](../../client/ui-settings-account/README.zh.md#desktop-onboarding)把它显示为 `engines` 步骤。页面为每个引擎显示一张卡片，Godot 在前，卡片上有该引擎适合做什么、它的状态和一个复选框。选中一个引擎会立即保存选择并开始安装；再次点击则把它从选择中去掉。选中引擎后出现“继续”，它不等待安装完成。没有选中任何引擎时，Host 保留上次保存的选择。

Unreal Engine 卡片显示 Epic 的黑色 Unreal Engine 图标，即 Epic [Brand Hub](https://brand.epicgames.com) 上的文件，只按比例缩小，放在与 Godot 标志相同的浅色底块上。Epic 把该标志授权给签署其 Unreal Engine 商标许可协议（Trademark License Agreement）的许可方，并且只允许在逐字附上其商标声明时使用，因此只要这张卡片显示，页面就在“返回”和“继续”那一行下方显示该声明，所有语言都保留 Epic 的英文原文。

不能在这台电脑上运行的引擎没有复选框，并会说明这一点。在任何引擎都不能运行的电脑上，不选择也会显示“继续”。窗口无法从 Host 读取引擎时也会显示；页面会说明这一点，并在能够读取后显示引擎。

### 设置中的一行

「设置 › 通用」显示**游戏引擎**，列出每个引擎的状态和一个开关。最后一个打开的引擎保持打开：它的开关被禁用，悬停文字说明原因。不能在这台电脑上运行的引擎可以关闭，但不能打开。只有所有者能看到这一行，因此 LiveShare 查看者看不到；没有插件提供引擎时，这一行不显示任何内容。

<a id="what-a-state-shows"></a>
### 各状态显示的内容

| 状态 | 卡片与设置行显示 | 用户可以 |
|---|---|---|
| `missing` | 选择该引擎后会安装它 | — |
| `missing`，需要 `engine` | 应安装哪个版本的 Unreal Engine | 打开 Epic Games 的[下载页面](https://www.unrealengine.com/download) |
| `missing`，需要 `xcode` | 安装 Xcode 并打开一次；如何选定不在 `/Applications/Xcode.app` 的 Xcode，写在引擎工具的错误信息中 | 打开 App Store 中的 Xcode 页面 |
| `missing`，需要 `visualStudio` | 安装或更新 Visual Studio，以及需要它的哪些部分 | 打开 Visual Studio 的[下载页面](https://visualstudio.microsoft.com/downloads/) |
| `missing`，需要 `agreement` | WASD Engine 会安装它自己的引擎构建版本，这是独立于 Epic Games 维护的分支；已知时写明下载多少；以及许可条款也适用于用户的游戏 | 阅读 `terms` 链接的许可条款，并点击**接受并安装**，它以许可条款的版本和窗口所显示的导出游戏提示的名称调用 `gameEngines/acceptTerms`；Host 拒绝时，引擎的状态会说明原因，直到用户再次接受 |
| `installing` | 安装正在做什么；下载大小已知时还有百分比和进度条 | — |
| `ready` | 已安装的版本；对带有 `terms` 的引擎，还写明它是 WASD Engine 自己的构建版本，一个独立于 Epic Games 维护的分支 | 阅读许可条款 |
| `failed` | 安装停止的原因；带有 `wrongFile` 时，说明引擎服务器上的文件不是所需的文件，更新后即可获取正确的文件 | 重试 |
| `unsupported` | 该引擎暂不支持这台电脑 | — |

除许可条款的链接外，链接和按钮只对所选引擎显示。

WASD Engine 像 [Unreal 插件](../unreal/README.zh.md#what-the-user-installs)那样提供引擎的自有构建版本时，用户从引擎制作方安装的引擎仍可使用。此时视图的 `ownBuild` 说明该构建版本的进展，卡片和设置行在引擎自己的状态下方按上表的方式显示它：

| `ownBuild` | 卡片与设置行显示 | 用户可以 |
|---|---|---|
| `missing`，只对所选引擎显示 | 该构建版本增加了什么，它会代替来自 Epic Games 的引擎运行用户的所有游戏，它无法打开 C++ 项目，用户要为此把 WASD Engine 设回那个引擎，以及 `agreement` 一行所说的内容 | 阅读许可条款，并点击**接受并安装** |
| `installing` | 安装正在做什么，并带有百分比和进度条 | 阅读许可条款 |
| `failed` | 安装停止的原因 | 阅读许可条款，并重试，后者会调用 `gameEngines/installOwnBuild` |

提供该构建版本时，引擎自己的状态不再说明 MetaHuman Creator 不可用，因为提供的内容已写明该版本包含它。

Unreal 插件报告 `metaHumanCoreData` 时，引擎卡片和设置会显示后台下载是否包含 MetaHuman Creator Core Data，或这些数据是否已经安装。此状态只反映文件是否齐全。待 Unreal 和核心数据就绪，**设置 › 通用 › 游戏引擎**会提供**高精度 MetaHuman** 选项。引导会提示此选项，无需登录。Epic 接收哪些数据以及如何回退到本机处理，详见 [Unreal](../unreal/README.zh.md)。

<a id="the-engine-of-a-new-game"></a>
### 新游戏的引擎

两个对话框在**游戏引擎**下以卡片显示各个引擎，由用户选一个：「创建游戏项目」对话框，通过其 slot `workspace.game-project.engine`；以及用户用其他智能体制作游戏时的[「开始开发」](../ui-game-mcp/README.zh.md#start-developing)对话框，通过 `game-mcp.start.engine`。卡片显示引擎的标志，并用几个词说明该引擎的安装情况：已安装的版本、未安装、正在进行的安装在做什么，或无法安装。卡片下方显示所选引擎还有哪些只有用户才能完成的事，如[各状态](#what-a-state-shows)所列；所选引擎自己不需要用户做任何事时，这里不提供 WASD Engine 的自有构建版本。再往下是 Epic 的商标声明，它的标志在这里与在[引导](#the-introductions-step)中一样需要这份声明。窗口从 Host 读到引擎后才显示卡片，并且只在这台电脑能运行至少两个引擎时显示。

| 对话框 | 最初显示为选中的卡片 | 选中引擎的作用 |
|---|---|---|
| 创建游戏项目 | 用户用来制作游戏的第一个引擎，两者都用时为 Godot；做出选择之前为 Godot | 引擎缺失或上次安装失败时，立即安装它。选择在创建项目时才改变 |
| 开始开发 | 项目的引擎；项目没有引擎时，没有卡片显示为选中 | 立即显示在卡片上和对话框的提示词中，并把引擎保存到项目、加入选择，从而安装它。无法保存的选择会重新显示项目的引擎 |

「创建游戏项目」发送其卡片显示为选中的引擎，用户没有动过卡片时也是如此，因此游戏用用户所看到的引擎制作。创建项目和复制提示词都不等待安装，也都不会替用户接受许可条款。

项目把它的引擎保存在 `<project>/.wasdengine/engine.json` 中，例如 `{"format":1,"engine":"unreal"}`，插件也为该项目各 Session 的 Git 工作树读取这个文件。用户原先不用来制作游戏的引擎会加入选择，但不会有引擎因此离开选择。对于还没有自己文件的游戏，这一记录说明它的引擎：

- `gamedev` 预设的[新游戏指引](../new-game-guidance/README.zh.md)在用户的第一条提示之后向 agent 写明它；
- 「开始开发」的提示词向其他 agent 写明它；
- [“游戏”标签页](../godot/README.zh.md#other-engines)说明它的安装情况。

如果用户已不再用项目的引擎制作游戏，该项目视为没有引擎，因为 agent 没有它的工具。

### 从未询问过的引导

如果引导在加入这一步之前就已结束，或因用户已配置 API Key 而从未显示，该安装就没有选择。它的游戏都是 Godot 游戏，因此窗口读到两个条目的设置后会把 Godot 保存为它的选择，Godot 随即安装，不再询问。用户同时做出的选择会保留：窗口的写入带有它所读设置的修订号，用户的选择保存后，Host 会拒绝这次写入。被拒绝后，窗口会重新读取设置；只要其中仍没有选择，它就再试一次，总共最多三次，并记录每次拒绝。连接丢失的写入会被记录，并在设置变化时（例如窗口重新读取设置时）再试。

### 注册引擎

引擎的插件以下列成员调用 `ctx.gameEngines.provide()`，并通过返回的函数撤销注册；为同一引擎注册第二个提供方会抛出错误。

| 成员 | 含义 |
|---|---|
| `id` | `godot` 或 `unreal` |
| `view(signal)` | 该引擎现在的可用程度，类型为 `GameEngineView`；reject 时该引擎显示为 `failed`，并附上错误消息 |
| `install(signal, again)` | 安装 WASD Engine 自己能安装的内容，或加入正在进行的安装，并在其结束后返回视图；失败时返回 `failed` 视图而不是 reject，`signal` 只结束等待，不结束安装。视图带有 `wrongFile` 之后，只有 `again` 表明是用户要求时才再次下载。`ownBuild` 所显示的内容不在其中，除非没有其他引擎可以运行游戏 |
| `installOwnBuild(signal)` | 可选：按用户的要求安装 `ownBuild` 所显示的 WASD Engine 自有构建版本，例如在下载失败后再次安装，并像 `install` 那样返回 |
| `accept(version, notice, signal)` | 可选：记录用户接受了视图的 `terms` 或 `ownBuild` 所指版本的许可条款，以及窗口所显示的提示，安装该许可条款所针对的内容，其他版本或提示则 reject |
| `connectMetaHuman(signal)` | Unreal 可选择实现。为设置启动可取消的登录流程，并返回 Epic 是否已确认登录。 |
| `watch(listener)` | 视图每次改变后调用 `listener`，直到调用返回的函数 |

插件在启动时以及每次 `game-engines/changed` 事件时，通过 `ctx.gameEngines.offers(id)` 查询 agent 是否获得该引擎的工具。`ctx.gameEngines.chosen()` 返回用户选择的引擎，做出选择之前返回 `undefined`。`ctx.gameEngines.projectEngine(folder)` 给出用户为项目选中的引擎，没有时为 `undefined`。

<a id="ask-which-engines-are-in-use"></a>
### 查询正在使用的引擎

两个方法供向已登录账号说明其游戏的插件使用：

| 方法 | 返回 |
|---|---|
| `usable(signal)` | agent 现在可以使用的引擎，即它们获得其工具且状态为 `ready` 的引擎。它不查看其他引擎，因此绝不会说出用户为其他用途安装了某个引擎。[用量报告](../agent-feedback/README.zh.md#the-usage-report)列出这些引擎 |
| `madeWith(folder, signal)` | 项目文件夹中位置最近的项目文件所属的引擎，最多向下查找三层文件夹：`project.godot` 对应 Godot，两者同样近时也是 Godot；`.uproject` 文件对应 Unreal Engine。游戏没有项目文件时为用户选中的引擎，两者都没有时为 `undefined`。[项目历史](../project-history/README.zh.md#backups-and-other-computers)把它告诉备份该项目的账号 |

### Remote

| Remote | 行为 |
|---|---|
| `gameEngines/follow` | 以流的形式发送选择和每个引擎的视图：先发送当前的，之后每次改变时再发送 |
| `gameEngines/choose` | 把一个或两个引擎保存为选择。空的选择以 `gateway/bad-request` 拒绝；Host 没有 Settings 服务，或插件没有 profile 条目时，以 `game-engines/settings-unavailable` 失败 |
| `gameEngines/pickForProject` | 保存项目的游戏所用的引擎，并把它加入选择。不是绝对路径时以 `gateway/bad-request` 拒绝；需要改变选择时，会像 `gameEngines/choose` 那样失败，此时项目保留它之前的选择；LiveShare 观看者不能调用它 |
| `gameEngines/installEngine` | 安装一个引擎，或加入它正在进行的安装，并在其结束后返回它的视图。没有插件提供的引擎以 `gateway/bad-request` 拒绝 |
| `gameEngines/installOwnBuild` | 安装用户的引擎旁边的 WASD Engine 自有构建版本，或加入它正在进行的安装，并在其结束后返回引擎的视图。WASD Engine 没有为其制作构建版本的引擎以 `gateway/bad-request` 拒绝 |
| `gameEngines/acceptTerms` | 记录用户接受了一个由 WASD Engine 自己安装的引擎的许可条款，或用户的引擎旁边的自有构建版本的许可条款，然后安装它，并在安装结束后返回引擎的视图。没有许可条款可接受的引擎，以及不是当前版本的许可条款或提示，以 `gateway/bad-request` 拒绝；LiveShare 观看者不能调用它 |
| `gameEngines/setMetaHumanCloud` | 所有者可以启动 Epic 登录流程，也可以取消登录并停用后续请求。引擎状态流会报告 `off`、`connecting`、`failed` 或 `on`。即便 Epic 登录状态随后过期，重启后仍会保留此设置。 |

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

选择保存在 `engines` 中，它是该行配置的 volatile 字段。`choose` 通过 Settings 服务写入它，随后 Loader 在正在运行的插件中更新它，插件便通知它的跟随者、发出 `game-engines/changed`，并安装缺失的所选引擎。在 profile patch 中手工更改时过程相同。插件停止时，它的跟随流和它对安装的等待随之结束；安装本身属于引擎的插件。

对于新项目，插件监听 `workspace/game-project-created`，Workspace 控制器派发该事件时带有请求中的引擎，插件像 `gameEngines/pickForProject` 那样保存它；插件不认识的引擎或无法保存的选择会使监听器失败：Host 保留项目，「创建游戏项目」告诉用户该项目缺少部分设置及其原因。插件还回答 `game-mcp/project-engine`，游戏 MCP 服务器通过它把项目的引擎告诉窗口。

浏览器部分挂载 `gameEngines` Remote，并在 Peer 可以调用 `gameEngines/follow` 期间注册引导步骤、设置行和两个对话框的卡片。它们都读取同一个 model。窗口启动时，它读取一次引擎，使对话框一打开就带有卡片；此后它只在其中之一显示时才跟随 Host。用户的选择立即显示，并按先后顺序保存，为项目做出的选择也包括在内；在 Host 的视图包含该选择之前，model 一直显示它；Host 拒绝时，model 恢复显示 Host 的选择，并给出一条消息。Host 拒绝用户接受许可条款时，它的视图不说明原因，因此 model 保存该原因，直到用户再次接受，或引擎或其自有构建版本开始安装。浏览器部分还回答「创建游戏项目」对话框的 `workspace/game-project-engine` 事件，给出用户选中引擎之前其卡片显示为选中的引擎。

| 文件 | 作用 |
|---|---|
| [`src/index.ts`](src/index.ts) | 选择、已注册的引擎、所选引擎的安装，以及各个 Remote |
| [`src/project-engine.ts`](src/project-engine.ts) | 项目的 `.wasdengine` 文件夹中对其引擎的记录 |
| [`src/project-files.ts`](src/project-files.ts) | 项目的文件所属的引擎 |
| [`src/setup.ts`](src/setup.ts) | 作为应用安装流程中一个工具的引擎 |
| [`src/types.ts`](src/types.ts) | 选择、引擎状态、安装进度与许可条款的传输类型 |
| [`src/client/mount.ts`](src/client/mount.ts) | 挂载 Remote、注册引导步骤、设置行与对话框的卡片，以及为从未询问过的引导选择 Godot |
| [`src/client/model.ts`](src/client/model.ts) | 跟随流、用户的选择及其保存 |
| [`src/client/EnginesStep.tsx`](src/client/EnginesStep.tsx) | 引导中的页面 |
| [`src/client/EnginesRow.tsx`](src/client/EnginesRow.tsx) | 「设置 › 通用」中的行 |
| [`src/client/EngineCards.tsx`](src/client/EngineCards.tsx) | 「创建游戏项目」与「开始开发」对话框的卡片 |
| [`src/client/EngineStatus.tsx`](src/client/EngineStatus.tsx) | 引擎的状态、链接、重试，以及对其许可条款的接受 |
| [`src/client/EngineIcon.tsx`](src/client/EngineIcon.tsx) | 引擎的标志，以及 Epic 的商标声明 |
| [`src/client/locales.ts`](src/client/locales.ts) | 八种语言的 `gameEngines` 词典 |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

以下页面介绍这一步所在的引导、新游戏的对话框，以及每个引擎安装和提供的内容。

- [ui-settings-account](../../client/ui-settings-account/README.zh.md#desktop-onboarding)——桌面引导、其他步骤及其 slot。
- [FORK.md](../../../wasdengine/FORK.md)——「创建游戏项目」对话框及其 slot。
- [ui-game-mcp](../ui-game-mcp/README.zh.md#start-developing)——「开始开发」对话框及其提示词。
- [godot](../godot/README.zh.md)——Godot 运行时及其下载，以及 Godot 工具。
- [unreal](../unreal/README.zh.md)——Unreal Engine 的安装，以及 Unreal 工具。
- [game-tool-setup](../game-tool-setup/README.zh.md)——应用的工具安装流程，它显示各引擎的进度。
- [游戏工具子系统页面](../../../docs/subsystems/gamedev.zh.md)——各游戏工具如何配合。

-----

<a id="model-experience"></a>
## 模型体验

间接影响：引擎的插件 [`godot`](../godot/README.zh.md#model-experience) 与 [`unreal`](../unreal/README.zh.md#model-experience) 只在用户用其引擎制作游戏时，才向 agent 提供它们的工具和系统提示词部分；[`new-game-guidance`](../new-game-guidance/README.zh.md#model-experience) 则写明用户为新游戏选中的引擎。

#### KV Cache 影响

更改选择会增加或移除某个引擎的工具声明和系统提示词部分，因此正在进行的对话从下一个步骤起失去已缓存的前缀，新游戏的引擎加入选择而使其改变时也是如此；再次保存同一选择以及安装的进展不会改变请求中的任何内容。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

这些限制说明用户可以选择哪些引擎，以及哪些事仍由用户完成；它们是当前包约束。

- **两个引擎**：本包只认识 Godot 与 Unreal Engine；加入其他引擎时，需要在 `GameEngineId` 中加入它的 id，在 `src/index.ts` 与 `src/client/model.ts` 的顺序中加入它的位置，在 `EnginesStep.tsx` 中加入图标，并在每个词典中加入文案。
- **项目的引擎是默认值**：它既不限制 agent 获得哪个引擎的工具，也不会在游戏有了文件之后改变，因此用户在提示词中要求其他引擎时会得到那个引擎，此后记录可能写着游戏并未使用的引擎。
- **Unreal Engine 需要 `godot` 行**：它的插件通过该行的服务运行游戏，因此禁用该行的 profile 两个引擎都没有。
- **选择之前不检查可用空间**：卡片写明 Unreal Engine 需要的空间；WASD Engine 自己的构建版本只在安装时才与磁盘的可用空间比较。
- **文件会保留**：关闭引擎不会删除它的任何文件：Godot 运行时留在 WASD Engine 的数据文件夹中；WASD Engine 自己的 Unreal Engine 构建版本也是如此；用户自己的 Unreal Engine 由用户以安装它的方式删除，即使用 Epic Games 的启动器。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

窗口为每个 Remote 命名空间提供一个服务对象，该对象有自己的成员，其中包括 `install`；窗口会拒绝挂载同名的方法，使整个插件在窗口中停止。因此该方法名为 `installEngine`。

</details>
