---
description: "WASD Engine 自带工具的安装流程：供维护者修改首次启动后 Blender、所选游戏引擎、MakeHuman 与动画库如何下载和安装、按什么顺序、引导、侧边栏与 Chat 在此期间显示什么，或插件如何把自己的安装交给这一流程。"
kind: "package-reference"
---

# @deepseek-ai/dsh-game-tool-setup

[English](README.md) | 中文

## 概述

桌面应用不附带制作游戏所用的大型工具。本插件在用户浏览引导、玩游戏和制作游戏时安装它们：先是 Blender，再是 MakeHuman 与动画库；用户选择 Godot 后，Godot 与它们同时安装。引导、左侧边栏底部和 Chat 会显示进度。除了需要某个尚未就绪的工具的智能体调用，没有任何操作需要等待安装。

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
- id: game-tool-setup
  name: '@deepseek-ai/dsh-game-tool-setup'
  config:
    background: !!js "ctx.get('profileContext')?.name === 'desktop'"
    removedToolData:
      - !!js dshHomePath('gimp')
      - !!js dshHomePath('supercollider')
```

| 选项 | 默认值 | 含义 |
|---|---|---|
| `background` | `false` | 有窗口开始跟随安装进度后，是否自动安装缺失的工具。否则每个工具在智能体的调用需要它时才安装，窗口只显示正在安装的工具。 |
| `retryInitialMs` | `60000` | 再次尝试安装失败的工具之前等待的毫秒数；服务器上的[文件有误](#the-tools)时不会自动重试。之后每失败一次，等待时间加倍。 |
| `retryMaxMs` | `3600000` | 等待时间的上限，不小于 `retryInitialMs`。 |
| `removedToolData` | `[]` | WASD Engine 已不再提供的工具的数据文件夹，每次启动时在后台删除，见[已移除工具的数据](#data-of-removed-tools)。其中的文件夹不是绝对路径或是根目录时，插件无法启动。 |

插件需要 `typert`。关闭这一行后，工具的行为与 `background` 关闭时相同：调用需要时才安装，窗口不显示任何相关内容。已移除工具的数据文件夹也会保留。

<a id="the-tools"></a>
### 工具

| 工具 | 由谁安装 | 内容 |
|---|---|---|
| `blender` | [`blender`](../blender/README.zh.md) | WASD Engine 自行构建的 `bpy` 模块及其 Python，适用于 Apple 芯片的 Mac 与 Windows x64 |
| `godot`、`unreal` | [`game-engines`](../game-engines/README.zh.md)，只针对用户用来制作游戏的引擎 | 引擎的插件所安装的内容 |
| `makehuman` | [`game-addons`](../game-addons/README.zh.md)，针对带有 `"toolSetup": "makehuman"` 的目录条目 | 扩展 MPFB，及其人物、服装与皮肤资源包 |
| `animations` | [`game-addons`](../game-addons/README.zh.md)，针对带有 `"toolSetup": "animations"` 的条目 | 动画库的压缩包，供之后安装它们的项目使用 |

打开 `background` 时，Blender、MakeHuman 与动画依次安装，让排在最前的工具独占网络连接；Godot 与它们同时安装，因为用户的第一个游戏很快就需要它。Game engines 插件也会自行安装所选引擎，安装流程会加入这次安装。Unreal Engine 的下载很大，安装流程只显示它的进度，并且只在用户要求时重试。

一个工具安装失败不会妨碍下一个。失败的工具会在 `retryInitialMs` 后重试，之后每次等待时间加倍，直至 `retryMaxMs`；每次启动时，以及用户点击**重试**时也会立即重试。重试时，Blender、MakeHuman 和动画库的下载会从已收到的字节继续，Godot 的下载则重新开始。智能体的调用需要某个工具时会立即安装它，即使还没有轮到它；如果它正在安装，则加入这次安装。

如果 Blender、Godot、MakeHuman 或动画库的服务器上的文件不是此版本 WASD Engine 所需的文件（根据服务器声明的大小、文件两次结束于同一字节，或 SHA-256 判断），该工具不会自动重试，因为再试一次只会重新下载同一个文件。这时列表会说明更新后即可获取正确的文件，需要该工具的智能体调用会立即以这一原因失败；只有点击**重试**和下次启动时才会再次请求服务器。服务器声明的大小不符时，请求在下载文件的任何内容之前就会结束。收到的是网页而不是文件（例如网络的登录页面）时，这种情况会自行消失，因此按连接中断处理。

窗口首次跟随安装进度时，安装流程才开始，因此没有窗口的 Host（例如用来测试已打包应用的 Host）不会下载任何内容。

<a id="what-the-window-shows"></a>
### 窗口显示的内容

| 位置 | Slot | 工具安装期间 | 全部就绪后 | 失败后 |
|---|---|---|---|---|
| [桌面引导](../../client/ui-settings-account/README.zh.md#desktop-onboarding)的每一页，以及其中的登录对话框 | `settings.account.onboarding.status` | **正在准备你的工具**、百分比与进度条 | **你的工具已准备就绪**，显示 6 秒；在对话框中则一直显示到对话框关闭，使其按钮保持原位 | 哪个工具无法安装，以及**重试** |
| 左侧边栏底部 | `sidebar.footer.action` | 以一行显示同样的内容；收窄的侧边栏中是一个图标，外圈随进度填满 | 同上，显示 6 秒 | 同上 |
| Chat 中正在运行的步骤下方 | `conversation.chat.process.status` | 某个调用等待工具时：等待哪个工具，以及它的进度 | — | — |

如果所有工具一开始就已就绪，则不显示任何内容。百分比覆盖所有正在安装的工具的下载，并且从不下降：有新的下载加入（例如用户刚选择的引擎）或某个下载失败时，进度条剩余的部分代表尚未完成的全部内容。工具的大小要到下载开始后才能得知；在此之前百分比保持不变，若尚无百分比，则进度条显示一段移动的色块。最后一个工具安装完成之前，百分比保持在 100 以下。

点击侧边栏中的这一行会打开工具列表，列出每个工具的用途、进度以及无法安装的原因，底部按最近 30 秒的速度估算下载还需多久。列表保持打开，直到点击其他位置、按下 Escape 或焦点离开它。

Chat 中的这一行在调用等待一秒后出现。它位于步骤组之外，因此无论步骤组是否展开都会显示。当调用的名称以工具的某个 `prefix` 开头，且对扩展而言其参数提到了其中一个扩展时，该调用就在等待这个工具；由其他调用发起的调用同样计入。`game_create_human` 算作在等待 MakeHuman 和 Blender；如果用户只用一种引擎制作游戏，还算作在等待该引擎。其他工具都就绪后，这一行才会显示引擎。Unreal 查找或组装已准备好的 MetaHuman 时也是如此，尽管此时只需要引擎。`game_create_character` 算作在等待相同的工具，但不包括它用不到的 MakeHuman。

### 交出安装

安装工具的插件调用 `ctx.toolSetup.provide()`，并通过返回的函数撤销注册；为同一工具注册第二个提供方会抛出错误。

| 成员 | 含义 |
|---|---|
| `id` | `blender`、`godot`、`unreal`、`makehuman` 或 `animations` |
| `installation` | `view(signal)`、`install(signal, again)` 与 `watch(listener)`，与 [`src/installation.ts`](src/installation.ts) 的类 `Installation` 相同。失败以 `failed` 视图表示；reject 也视为失败。视图带有 `wrongFile` 时，表示服务器上的文件不是所需的文件，安装流程只在用户要求时再次安装该工具，并以 `again` 告知这一点 |
| `calls` | 需要该工具的调用：一个列表，或一个在每次查看时给出该列表的函数。每一项有 `prefix`（智能体工具的名称如何开头）和可选的 `naming`（这类调用的参数须包含其中之一的词） |

视图为 `unsupported` 时不显示该工具，例如用户没有选择的引擎，或无法运行 Blender 构建版本的电脑。

`ctx.toolSetup.installation(steps)` 根据查找和安装某项内容的步骤创建一个 `Installation`，由创建它的插件释放：`look(signal)` 说明它已就绪、缺失，还是没有需要安装的内容，`install(progress, signal, again)` 下载并安装它，可选的 `bytes()` 预先给出其下载大小，可选的 `isWrongFile(error)` 说明 `install` 是否因服务器上的文件不是所需的文件而失败。它为所有调用方一次只安装一遍；发生这种失败后，只有带 `again` 的 `install`，或在 `refresh()` 告知缺失的内容已变化之后的 `install`，才会再次安装。`install` 开始安装或加入正在进行的安装，调用方的信号中止时安装仍会继续；`watch` 在每次变化和每收到 1 MB 时通知。没有 Client 部分的插件也可以从 `@deepseek-ai/dsh-game-tool-setup/installation` 打包这个类，例如 Blender，它的安装在没有本插件时也存在。

### Remote

| Remote | 行为 |
|---|---|
| `toolSetup/follow` | 以流的形式按显示顺序发送各工具：先发送当前的，之后每次改变时再发送，每秒最多四次。打开 `background` 时，第一个跟随者会启动安装流程 |
| `toolSetup/retry` | 立即重试所有失败的工具，包括服务器上的文件有误的工具，并在重试开始后返回 |

两者都只属于所有者：LiveShare 观看者不能调用它们，因此看不到这些内容。

<a id="data-of-removed-tools"></a>
### 已移除工具的数据

1.2.3 及更早的版本带有 GIMP 与 SuperCollider 的工具，它们把文件存放在 WASD Engine 数据文件夹中的 `gimp` 与 `supercollider` 里；数据文件夹默认为 `~/.wasdengine`，可由 `DSH_HOME` 改到别处。这些文件包括 worker 脚本、各 worker 的文件夹、GIMP 的配置文件夹，在 Windows 上还有应用解压到那里的 GIMP 运行时，有数百 MB。每次启动时，插件在后台依次删除 `removedToolData` 中的文件夹；启动不会等待它，也不会显示或记录任何内容。每个文件夹先移到它旁边的 `.<name>.removed`，再从那里删除。早期版本的服务器进程可能还在使用某个文件夹时（它的 `workers/<进程 id>` 文件夹属于一个正在运行的进程即表明这一点），或者系统拒绝移动它时（例如 Windows 上有程序从中运行时），这个文件夹会保留到之后的某次启动。中途被打断的删除留在 `.<name>.removed` 中的内容会在下次启动时删除。插件停止时，清理在处理下一个文件夹之前结束，并等待正在进行的删除完成。文件夹中的链接只删除链接本身，不删除它指向的内容；列出的文件夹及其 `.<name>.removed` 之外的任何内容都不会改变：用户自己的 SuperCollider 文件夹（例如 Windows 上的 `%LOCALAPPDATA%\SuperCollider`）会保留，用户自己的配置移到别处的数据文件夹也会保留。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

每条通道（lane）按顺序安装自己的工具：查看每个工具，安装第一个缺失的，然后重新查看。没有缺失的工具时，它等待某个工具发生变化，或等到失败的工具该重试时；服务器上的文件有误的工具不会到重试的时候。通道请求安装的方式与智能体的调用相同，因此两者共用一次下载；在此期间由其他调用安装好的工具会直接被视为就绪。插件停止时，它的通道、重试与流随之结束；正在进行的安装属于工具自己的插件。

浏览器部分在有界面读取安装进度时跟随 Host，侧边栏中的这一行始终在读取。`SetupProgress` 根据先后到达的视图计算阶段、百分比与剩余时间：从第一个工具开始安装到没有工具在安装为止，期间安装的工具算作一轮。

| 文件 | 作用 |
|---|---|
| [`src/index.ts`](src/index.ts) | 服务 `toolSetup`、各通道的顺序，以及 Remote |
| [`src/lane.ts`](src/lane.ts) | 依次安装的工具，以及失败后的等待 |
| [`src/tool.ts`](src/tool.ts) | 单个工具，以及窗口如何显示它的安装 |
| [`src/installation.ts`](src/installation.ts) | 工具的插件交出的 `Installation`，也是入口 `/installation` |
| [`src/removed-tools.ts`](src/removed-tools.ts) | 删除已移除工具的数据文件夹 |
| [`src/types.ts`](src/types.ts) | 工具及其进度的传输类型 |
| [`src/client/mount.ts`](src/client/mount.ts) | 挂载 Remote，以及三处注册 |
| [`src/client/model.ts`](src/client/model.ts) | 跟随流，以及“已准备就绪”显示多久 |
| [`src/client/progress.ts`](src/client/progress.ts) | 百分比与剩余时间 |
| [`src/client/SetupLine.tsx`](src/client/SetupLine.tsx) | 引导中的一行 |
| [`src/client/SetupRow.tsx`](src/client/SetupRow.tsx)、[`src/client/SetupList.tsx`](src/client/SetupList.tsx) | 侧边栏底部的一行及其列表 |
| [`src/client/SetupWait.tsx`](src/client/SetupWait.tsx) | Chat 中的一行，以及哪个调用在等待哪个工具 |
| [`src/client/locales.ts`](src/client/locales.ts) | 八种语言的 `toolSetup` 词典 |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

以下页面介绍每个工具安装的内容，以及显示安装进度的位置。

- [blender](../blender/README.zh.md)——Blender 的构建版本及其下载，以及 Blender 工具。
- [game-addons](../game-addons/README.zh.md)——扩展目录、压缩包与扩展存储。
- [game-engines](../game-engines/README.zh.md)——游戏引擎的选择及其安装。
- [ui-settings-account](../../client/ui-settings-account/README.zh.md#desktop-onboarding)——桌面引导及其 slot。
- [ui-chat](../../client/ui-chat/README.zh.md)——Chat 的步骤组及其 slot。
- [游戏工具子系统页面](../../../docs/subsystems/gamedev.zh.md)——各游戏工具如何配合。

-----

<a id="model-experience"></a>
## 模型体验

间接影响：工具所属的插件 [`blender`](../blender/README.zh.md#model-experience)、[`game-addons`](../game-addons/README.zh.md#model-experience) 以及[游戏引擎](../game-engines/README.zh.md#model-experience)的插件，其调用会等到所需工具安装完成。

#### KV Cache 影响

无：任何安装及其进度变化都不会改变请求，等待过的调用与未等待的调用结果相同。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

这些限制说明安装流程会告诉用户什么，以及哪些事仍由用户完成；它们是当前包约束。

- **五个工具**：加入其他工具时，需要在 `ToolSetupId` 中加入它的 id，在 `src/index.ts` 的 `TOOL_IDS` 中加入它的位置；如需自动安装，还要加入 `LANES`；并在每个词典中加入名称与用途。
- **不能暂停**：用户既不能暂停下载，也不能挑选工具；关闭插件后，缺失的工具要等到调用需要时才安装；在“扩展”对话框中关闭某个扩展，则不会安装它。
- **原因为英文**：工具无法安装的原因来自它的插件，以英文给出。只有服务器上的文件有误这一原因以用户的语言显示，插件的原文作为悬停文本。
- **按名称判断调用**：Chat 根据调用的名称与参数判断它是否在等待。自行使用工具的命令（例如运行 Blender 的 shell 命令）不会显示这一行。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

入口 `/installation` 对应的 `lib/installation.js` 是单独的 bundle：若发布编译后的模块，就会一并发布编译后的视图，而这些视图导入的样式表并不随包发布。Blender 插件内联该类，因此没有本插件也能安装 Blender。它的 `tsdown.config.ts` 把该入口指向编译后的模块，因为 Host 构建阶段会同时构建各个包，届时这个 bundle 可能尚未生成；其他内联该类的插件也需要同样的一行配置。

</details>
