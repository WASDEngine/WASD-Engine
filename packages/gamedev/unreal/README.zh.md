---
description: "供 agent 使用的 Unreal Engine：供部署者与维护者配置 unreal_project、unreal_run、unreal_play、unreal_logs、unreal_stop、unreal_tools、unreal_edit、unreal_python 与 unreal_package 工具如何找到用户自己的 Unreal Engine 5.9 或安装 WASD Engine 自己的构建版本、为用户的引擎编译 WASD Engine 的插件、在 Mac 或 Windows 电脑上启动游戏与无窗口编辑器、打包游戏，以及为 Windows、macOS 与浏览器导出游戏，或修改该插件或该构建版本。"
kind: "package-reference"
---

# @deepseek-ai/dsh-unreal

[English](README.md) | 中文

## 概述

Unreal 插件让 agent（智能体）制作、编辑、运行、测试、打包和导出 Unreal Engine 5.9 游戏，前提是用户的[引擎选择](../game-engines/README.zh.md)包含 Unreal。Unreal Engine 在无窗口模式下运行，使用用户从 Epic Games 安装的引擎；安装了 WASD Engine 的自有构建版本后，则使用后者。该版本是独立于 Epic Games 维护的 Unreal Engine 分支，在用户接受 Epic 的许可条款后下载。游戏在“游戏”标签页中运行，无窗口编辑器修改关卡、蓝图和资产。桌面应用不附带 Unreal Engine 的任何部分。通过 WASD Engine 的 MCP 服务器连接的 agent 获得相同的工具。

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
- id: unreal
  name: '@deepseek-ai/dsh-unreal'
  config:
    dataRoot: !!js dshHomePath('unreal')
```

本插件需要 `godot` 行，该行的服务运行它的游戏并在“游戏”标签页中显示；还需要 `game-engines` 行，该行保存用户的选择。没有 `gameMcp` 服务时，连接的 agent 没有这些工具；没有 `attachments` 服务，或模型不接受图片时，结果中没有图片。

| 选项 | 默认值 | 含义 |
|---|---|---|
| `dataRoot` | 必填 | 存放 WASD Engine 已编译的插件、它下载的 Unreal Engine 构建版本、用户对 Epic 许可条款的接受记录、正在制作的[导出](#exports)，以及[未完成的游戏和项目](#packaging)的记录的绝对文件夹 |
| `engineVersion` | `5.9` | 使用的 Unreal Engine 版本，形如 `主版本.次版本` |
| `engineRoot` | 空 | 填入包含 `Engine` 的绝对路径时，只使用该引擎，也不向用户提供其他引擎。留空时，WASD Engine 的自有构建版本安装完成且用户接受其许可条款后使用它；在此之前，使用 Epic 启动器的安装记录或默认目录中的引擎。参见[运行哪个 Unreal Engine](#what-the-user-installs) |
| `ownBuildVersion` | `5.9.0-wasd.2` | [WASD Engine 自己的构建版本](#own-build)的版本 |
| `ownBuildManifestUrl` | [发布清单](https://github.com/WASDEngine/WASD-Engine/releases/download/unreal-5.9.0-wasd.2-add-ons.1/manifest-0fedcf60765eab9e-3a5bfa2ce27fe2ba-077d4cc91edab863-2bbbf8e6f5f06f35.json) | 该构建版本清单的 URL，[`BUILD.md`](../../../wasdengine/unreal/BUILD.md#manifest-and-archives) 介绍了它：`https` URL，或这台电脑的 `http` URL；为空时不下载新版本，但仍可使用已安装的版本 |
| `ownBuildManifestSha256` | `35a392d46922404a7a020c964365f381f43f83233bc0f2e22996a56c94ba0c36` | 该清单的 SHA-256，小写十六进制；为空时不检查清单 |
| `engineArgs` | `[]` | 每个启动的游戏和编辑器附加的命令行选项。没有任何检查，因此不要写入会打开窗口的选项，即 [`unreal_run` 所拒绝的](#the-game)那些 |
| `width`、`height` | `1280`、`720` | 启动时没有指定大小时，游戏画面的像素大小；启动时每边可指定 1 到 16384，总像素数最多为 7680x4320 的像素数 |
| `maxFps` | `60` | 游戏每秒的最高帧数；项目自己更低的限制保持不变，游戏运行时才设置的限制也是如此 |
| `streamFps` | `60` | 不能显示[游戏自己的画面](#the-game)的窗口每秒收到的帧数，1 到 60；Windows 上的每个窗口都属于这种情况 |
| `streamMaxWidth` | `1920` | 这些帧的最大宽度，以像素为单位，64 到 4096 |
| `startTimeoutMs` | `1200000` | 游戏或编辑器启动的期限，20 分钟，因为项目第一次启动时要编译着色器 |
| `stopGraceMs` | `3000` | 从请求进程结束到强制结束之间的宽限时间；忽略请求的进程会用去两倍的时间，而这必须在应用关闭时等待的几秒之内 |
| `callTimeoutMs` | `600000` | 编辑器工具单次调用的期限；超过后编辑器会被结束 |
| `humanTimeoutMs` | `2700000` | 本地导入角色或组装预设的时限。它与 `startTimeoutMs`、`callTimeoutMs` 中最长的一个，也是 Unreal 自行结束停滞的编辑器之前等待的时间，否则该时间为 15 分钟 |
| `editorIdleMs` | `600000` | 没有使用的无窗口编辑器保留多久 |
| `maxEditors` | `2` | 同时运行的无窗口编辑器的最大数量；每个占用数 GB 内存 |
| `buildTimeoutMs` | `3600000` | 编译 WASD Engine 的插件或项目 C++ 代码的期限，以及解压 WASD Engine 构建版本的一个归档或读取其可用空间的期限 |
| `packageTimeoutMs` | `7200000` | 打包游戏的期限 |
| `checkIntervalMs` | `5000` | 两次查找用户安装的 Unreal Engine、Xcode 或 Visual Studio 之间的时间，以及自己的构建版本清单读取失败后到下一次读取的时间 |
| `outputBytes` | `8388608` | 进程的每个输出流保留的字节数 |

以 `Ms` 结尾的每个选项最多为 `2147483647`，即 Node 能等待的最长时间。

游戏运行的限制，例如同时运行多少个以及启动所需的内存，由 [`godot` 行](../godot/README.zh.md#use-this-package)决定。

<a id="what-the-user-installs"></a>
### 运行哪个 Unreal Engine

Unreal 在搭载 Apple 芯片且运行 macOS 14 或更高版本的 Mac 和 Windows x64 电脑上运行，使用 WASD Engine 的[自有构建版本](#own-build)，或用户从 Epic Games 安装的 Unreal Engine。`engineRoot` 为空时，插件自行选择其中之一：

| WASD Engine 的自有构建版本 | 运行的引擎 |
|---|---|
| 已安装，且用户已接受其许可条款 | 自有构建版本。WASD Engine 更新后，启动时会等待插件新版本的小型下载。插件不再查找其他引擎 |
| 未安装、正在下载、安装失败，或用户尚未接受许可条款 | 来自 Epic Games 的引擎，前提是它和编译器都已就绪。否则显示自有构建版本的状态，例如请用户接受许可条款；Epic Games Launcher 正在安装或更新引擎时，这项请求显示在该引擎的状态下方 |

来自 Epic Games 的引擎可以使用时，它的卡片和设置行会在下方提供自有构建版本，并显示下载的进展；工具和游戏都不等待这次下载。自有构建版本就位后，下一次启动就使用它：正在运行的编辑器会在下一次调用时用它重新启动，除非编辑器中有未保存的更改；正在运行的游戏继续使用原来的引擎，直到再次启动。插件不会改动来自 Epic Games 的引擎的文件。

WASD Engine 的自有构建版本不能运行含有 C++ 代码的项目。安装它之后要运行这样的项目，请在 `$DSH_HOME/profiles/<profile>/cordis.patch.yml`（桌面应用中为 `~/.wasdengine/profiles/desktop/cordis.patch.yml`）中将 `engineRoot` 设为来自 Epic Games 的引擎的文件夹，然后重新启动 WASD Engine。patch 会替换该行的整个 `config`，所以必须保留 `dataRoot`，缺少它时插件不会加载：

```yaml
- id: unreal
  config:
    dataRoot: !!js dshHomePath('unreal')
    engineRoot: '/Users/Shared/Epic Games/UE_5.9'
```

Windows 路径也要用单引号括起来，例如 `'C:\Program Files\Epic Games\UE_5.9'`：在双引号中，YAML 会把反斜杠当作转义符。该配置下的所有 Unreal 项目都会使用这个引擎，WASD Engine 也不再提供自有构建版本。来自 Epic Games 的引擎需要编译器，两者都由用户安装：

- **Unreal Engine 5.9**：按 Epic Games 的许可条款，用 [Epic Games Launcher](https://www.unrealengine.com/download) 安装。安装选项“Templates and Feature Packs”包含新项目所用的模板。
- **Xcode**：在 Mac 上从 App Store 安装，并打开一次以接受它的许可条款。Unreal 用它编译代码和着色器；只有 Apple 的命令行工具是不够的。插件使用用户在 Xcode 的设置中或用 `xcode-select` 选定的 Xcode，或用户自己的 `DEVELOPER_DIR` 指向的 Xcode。系统没有指向任何 Xcode 时（例如选定的是命令行工具），插件使用 `/Applications/Xcode.app`；名称不同或位于其他位置的 Xcode，在用户选定后即可使用。Unreal Engine 5.9 接受 Xcode 15.2 至 27.9。
- **[Visual Studio](https://visualstudio.microsoft.com/downloads/) 2026，或 17.14 及更高版本的 2022**：在 Windows 上安装，并带有工作负载“Desktop development with C++”“Game development with C++”和“.NET desktop development”。Visual Studio 2026 还需要单个组件“MSVC Build Tools v14.50 for x64/x86”：它的工作负载附带的是最新的编译器，而 Unreal Engine 5.9 面向 14.50，并拒绝 14.51。免费的 Community 版就够用。插件查找带有 C++ 编译器的 Visual Studio；缺少其他部分的构建会失败，并写明需要添加什么。

在用户用 Unreal 制作游戏、而自有构建版本尚未就位期间，如果来自 Epic Games 的引擎或其编译器还不存在，插件每隔 `checkIntervalMs` 查找它们，自有构建版本正在下载或下载失败后也是如此。两者都就绪后，它为该引擎的构建把自己的插件编译到 `<dataRoot>/plugin/<build>-<hash>/`，在 Apple M5 Max 上约 20 秒；如果 Xcode 缺少 Apple 的 Metal 编译器，会先下载它。Unreal Engine 或插件的 C++ 代码更新后会重新编译；只更新插件的 Python 脚本则不会。每次编译会先删除该文件夹旁边一天内没有任何 Host 使用过的内容，例如为早先的引擎编译的插件；每次运行都会把所用的插件标记为已使用，因此另一个 Host 正在运行的插件会保留，它仍在其中编译的文件夹也会保留。除了 Unreal 自己的工具写入的文件之外，引擎的文件夹没有任何改变，项目中也没有任何内容引用 WASD Engine。

用于创建角色的 Epic 服务默认关闭。`game_create_human` 会优先在 Creator 自带的预设和项目在 Presets Directories 中配置的目录中查找本机已有面部绑定和纹理的 MetaHuman，跳过尚未保存的修改。两种自有构建版本都包含 Creator 和 Core Data，引擎卡片会显示这些文件是否齐全。自带预设即使能预览，也可能缺少面部绑定或全分辨率源纹理：Core Data 自带的 29 个预设都没有这些纹理，因此不启用 Epic 时，只有用户自己准备好的预设可用。没有可用预设且项目可安全重试时，自动创建流程会改用 MakeHuman 在本机生成角色。如果编辑器中有未保存的更改，而加载 Creator、从缺少 Creator 的引擎换到已安装的引擎，或清除之前组装遗留的资产需要重启编辑器，从而丢失这些更改，也会改用 MakeHuman，因为导入 MakeHuman 角色无需重启。此时结果的 `note` 会提示先保存项目，再传入 `creator: "metahuman"`。如果项目自身已启用 Creator，其编辑器已经加载 Creator，会直接继续使用。如果编辑器仍在完成被中止的调用，或者已有 `maxEditors` 个其他编辑器在工作而无法启动，工具会停止并说明原因。

打开**设置 › 通用 › 游戏引擎 › 高精度 MetaHuman**，选择**通过 Epic 启用**。独立的无界面 Unreal 进程会打开空项目，请求 Epic 复用已有登录状态或打开账号登录页面。Epic 的 SDK 管理登录，WASD Engine 只在 profile 中保存偏好。取消登录或登录失败时，此选项保持关闭。若登录已过期，可关闭后重新启用此选项。

启用后，同一工具可向 Epic 请求所选自带预设的面部和身体源纹理，并将该预设的面部几何数据发送给 Epic 完成绑定。项目中的预设仍在本地处理。每个角色按需请求，外部智能体的调用也适用。MetaHuman 的默认质量改为 `cinematic`。`cinematic` 和 `hero` 请求最高 8K 的源纹理，`game` 和 `crowd` 请求 2K。组装时可能降低部分纹理的分辨率。**关闭**后，新角色请求会在本机处理，不影响正在进行的任务、已保存的项目资源或 Epic 的登录状态。启用 Epic 时，组装失败的原因和 `note` 都不会引用 Unreal 日志中的任何内容，因为日志可能包含用户的 Epic 账号名称。

用 `creator: "makehuman"` 可直接使用 MakeHuman，无需 Epic 账号。Unreal 将其 GLB 导入 `/Game/People/<name>`，并把其中共用一个骨架的网格体合并为一个骨骼网格体。眉毛、睫毛和带遮罩的头发会改用 Unreal 为 glTF 遮罩提供的父材质 `MI_Default_Mask_DS`：启用 Substrate 时，导入器会把它们设为半透明，使发丝的前后顺序出错，边缘发白。带有变形目标的角色，其每个材质都会标记为可用于变形目标。只有编辑器会自动补上这个标记；没有它时，变形目标一旦使某个部位变形，游戏就会用 Unreal 的灰色默认材质绘制该部位。工具会检查 Unreal 是否保存了该网格体，它是否带有身体绑定，以及是否包含每个使任一顶点移动至少半毫米的变形目标。除 `crowd` 质量外，角色还必须有眼部骨骼以及变形目标 `blink_l`、`mouth_open` 和 `smile`。在骨骼网格体组件上调用 `set_morph_target`，用 0 到 1 之间的权重控制它们，或控制 `jawOpen`、`eyeBlinkLeft` 和 `mouthSmileRight` 等 ARKit 名称的变形目标。

用 `creator: "metahuman"` 可要求使用 MetaHuman 预设，也可以用 `metahuman_preset` 按名称指定预设。找不到符合要求的预设时，这两种方式都会报错并停止。

预设保留其年龄和皮肤纹理。服装样式会调整支持改色的服装颜色。`hero` 使用 Optimized High，`game` 使用 Medium，`crowd` 使用 Low，`cinematic` 使用 Cinematic 管线。工具验证组装后的蓝图后才会为项目启用 Creator，并返回 `/Game/MetaHumans/<name>` 中的可编辑角色和蓝图。如果组装已完成但 Unreal 在过程中记录了错误，结果的 `note` 会给出该错误。如果组装可能留下不完整的资产，或组装结果不明，工具即使在自动模式下也会停止。请在重试前检查项目资产。

生成 MakeHuman 模型之前，插件会拒绝无法接收它的项目：更新版本 Unreal Engine 的项目；旧版本的项目，直到调用像[保存资产的工具](#the-tools)那样传入 `convert: true`；以及已有同名角色的项目。

<a id="own-build"></a>

[自有构建版本](../../../wasdengine/unreal/BUILD.md)包含 Unreal Engine 5.9.0，制作蓝图游戏时无需 Epic Games Launcher、Xcode 或 Visual Studio。用户在引导或“设置 › 通用”中阅读 Epic 的许可条款并按下**接受并安装**。只有按下这个按钮才会授权本次运行的应用下载引擎。提示会说明导出的游戏含有 Unreal Engine 技术，须遵守 Epic 许可条款及其分成要求。按下按钮时会指明窗口所显示的许可条款版本和提示；只要其中之一不是当前的，例如来自 WASD Engine 更新期间一直打开的页面，插件就会拒绝。`<dataRoot>/agreement.json` 中的记录允许应用重启后复用已安装的构建版本，也允许单独更新插件。许可条款或导出提示更新、需要重新下载引擎或无法读取记录时，用户需要再次确认。

配置发布版本后，同一后台安装任务将构建版本、已编译的插件、Creator Core Data 和构建版本的[附加组件](#exports)下载到 `<dataRoot>/engine/`。`ownBuildManifestUrl` 指定的清单提供下载和解压后的大小。插件无法读取清单时，卡片提供自有构建版本而不写明大小；清单中没有适用于这台电脑的构建版本时，卡片不再提供它。安装程序额外预留 2 GB，校验归档，并使用 `creatorDataSha256` 核对解压出的 Creator 文件，然后再将构建版本移到目标位置。仅更新插件时会复用现有引擎和 Core Data，包括其他 Host 同时安装的构建版本。从源码运行时，插件会先检查 Windows 上的 `runtime/win32-x64/` 或 Mac 上的 `runtime/darwin-arm64/`，再考虑下载。

下列状态是运行游戏的引擎的状态。来自 Epic Games 的引擎和编译器都已就绪时，以该引擎的状态为准，卡片在其下方显示自有构建版本是 `missing`、`installing` 还是 `failed`。Epic Games Launcher 正在安装或更新引擎、而自有构建版本为 `missing` 时也是如此。其他情况下以自有构建版本的状态为准；插件未能为来自 Epic Games 的引擎编译、而自有构建版本正在下载时也是如此。

| 状态 | 含义 | [引擎的卡片](../game-engines/README.zh.md#what-a-state-shows) |
|---|---|---|
| `unsupported` | 既不是搭载 Apple 芯片且运行 macOS 14 或更高版本的 Mac，也不是采用 Intel 或 AMD 处理器的 Windows 电脑 | `unsupported` |
| `missing`，需要 `engine`、`xcode` 或 `visualStudio` | 没有自有构建版本可以提供（例如设置了 `engineRoot`），而用户还没有安装它，或还没有选定不在 `/Applications/Xcode.app` 的 Xcode | `missing`，并写明需要什么 |
| `installing`，阶段 `external` | Epic Games Launcher 正在安装或更新引擎，而没有自有构建版本可以提供，或用户还没有接受它的许可条款 | `installing` |
| `uncompiled` | 两者都已就绪，但插件还没有为这个构建编译 | `missing` |
| `installing`，阶段 `preparing` | 正在编译插件 | `installing` |
| `missing`，需要 `agreement` | WASD Engine 自己的构建版本等待用户接受 Epic 的许可条款；读到清单后带有下载的大小 | `missing`，并带有许可条款的链接和**接受并安装** |
| `downloadable` | 用户在本次运行的应用中接受了许可条款，或者更早接受过、而构建版本只缺 WASD Engine 的插件；下载即将开始 | `missing` |
| `installing`，阶段 `downloading` 或 `extracting` | 正在下载构建版本（带有已收到的字节数）或解压它 | `installing`，并带有进度 |
| `ready` | 游戏和编辑器可以启动 | `ready`，并带有引擎的版本；使用 WASD Engine 自己的构建版本时，还带有许可条款的链接和它是一个分支的说明 |
| `failed` | 编译失败，消息引用编译器的错误；WASD Engine 的构建版本没有下载或解压成功；或者有什么使插件无法查找，例如磁盘已满。如果构建版本的服务器上的文件不是锁定的文件，消息会说明更新 WASD Engine 后即可获得正确的文件，并且只有**重试**和**接受并安装**会再次下载它，agent 的调用不会 | `failed`，并带有**重试** |

工具调用发现插件还没有编译时会先编译它；缺少引擎或编译器时调用失败，并说明用户必须安装什么。在需要 `agreement` 的状态下，调用失败，并说明只有用户能在“设置 › 通用”中接受 Epic 的许可条款，或者改为安装来自 Epic Games 的 Unreal Engine 和编译器。自有构建版本正在下载、而没有其他引擎可以运行时，调用说明几分钟后再试。下载失败后，只有在没有其他引擎可以运行时，调用才会再次下载，出现错误的文件之后则从不再次下载；来自 Epic Games 的引擎可以使用时，只有自有构建版本的**重试**和**接受并安装**会再次下载。如果已有构建版本，只是新版 WASD Engine 的插件下载失败，消息还会提到 `engineRoot`，因为在这次下载成功之前没有其他引擎运行。

<a id="the-tools"></a>
### 工具

| 工具 | 作用 |
|---|---|
| `unreal_project` | 像编辑器的项目浏览器那样，用 Epic 的模板 `first_person`、`third_person`、`top_down`、`vehicle` 或 `blank` 创建项目，可带模板的一个变体（例如 `Combat`），或在用户自己的引擎上使用 C++。游戏打开变体的地图。它拒绝已经包含项目的文件夹，也拒绝其中已有新项目所用名称（例如 `Content`，不论大小写）的文件夹；无法完成的项目不会在那里留下自己的文件 |
| `unreal_run` | 编译项目的 C++ 代码后，在“游戏”标签页中启动或重新启动游戏；可以指定其他地图、大小、声音或命令行选项，并按要求返回一张图片 |
| `unreal_play` | 在一次调用中测试游戏：启动游戏，项目文件改变时重新启动，然后运行最多 32 个步骤，每步是输入事件、Python 或一条控制台命令，并可带等待和截图；返回各步骤的值、新的错误与警告，以及一张把每次截图排成编号图块的图片 |
| `unreal_logs` | 读取蓝图和项目自己的 C++ 代码输出的内容、错误和警告 |
| `unreal_stop` | 停止游戏，并按要求停止项目的无窗口编辑器 |
| `unreal_tools` | 列出、搜索和描述编辑器自己的工具；Unreal Engine 5.9.0 有 119 组共 2,354 个 |
| `unreal_edit` | 按顺序运行最多 40 次这些工具的调用，在第一次失败时停止，保存改变的内容，并最多显示它们返回的 4 张图片 |
| `unreal_python` | 在编辑器中用 `unreal` 模块运行 Python 并保存改变的内容，或在正在运行的游戏中运行 |
| `unreal_package` | 为这台电脑自己的系统打包游戏，在 Mac 上成为一个应用，在 Windows 上成为一个带有 `.exe` 的文件夹，供玩家使用，或带有控制台和日志 |

调用用 `.uproject` 文件所在的文件夹或其上级文件夹指定项目，路径相对于 Session 的工作目录；不带 `project` 时使用最近的一个，最多向下查找三层文件夹。另一台计算机上的路径（例如 `\\host\share`）作为 `project` 或 `unreal_package` 的 `folder` 都会失败，因为在 Windows 上打开它会以用户的名义登录那台计算机。

WASD Engine 自己的构建版本不编译任何东西。在 Unreal 启动之前，插件会拒绝带有 C++ 代码的项目，或开启了该构建版本所没有的插件的项目，并说明要改什么；`unreal_package` 还会拒绝构建版本的游戏程序所不含代码的插件。因此，用 `vehicle` 模板创建的新项目不带 Epic 的插件 `GameInputWindows`，这些游戏在 Windows 上不会通过 Microsoft 的 GameInput 读取赛车方向盘。

Unreal 会误读命令行上项目路径中的某些字符：在所有系统上是短破折号（–）；在 Mac 上还有 `$`、`"`，以及含有空格的路径中的 `=`；在 Windows 上则是不含普通空格的路径中的其他任何空白字符，例如日文文本中的全角空格。短破折号会使 Unreal 在启动时结束；遇到其他字符时，它会读成另一个路径，在那里找不到项目，它的编辑器就会打开用户上次打开的项目。因此，工具不会创建、打开或打包位于这种路径的项目，也不会把游戏打包到这种路径中；失败消息会指明该字符，让用户可以重命名文件夹。用户在新游戏的对话框中选择 Unreal Engine 时，对话框也会拒绝这种路径。

`unreal_run` 打开的地图也在这条命令行上。它的名称可以使用任何语言，例如 `/Game/マップ/レベル1`。名称不能含有 Unreal 在所有包名中都拒绝的字符，也不能含有 Unreal 允许用于文件夹名称、却会在命令行上误读的字符：其他空白字符、`=`、`$` 和短破折号。名称也不能以 `Commandlet` 结尾，否则 Unreal 会运行这个名称的程序，而不是游戏。WASD Engine 自己的插件的路径同样在命令行上，它位于 `dataRoot` 之下：如果其中含有短破折号，或在 Mac 上含有 `$` 或 `"`，游戏和编辑器都不会启动，失败消息会请用户移动 WASD Engine 的数据文件夹；该文件夹是 `~/.wasdengine`，除非 `DSH_HOME` 指定了别处。

Unreal 按正在运行的引擎的版本保存资产，此后更旧的引擎就无法再打开它。因此，当 `.uproject` 文件的 `EngineAssociation` 指明的版本比 WASD Engine 运行的版本更旧时，`unreal_edit`、`unreal_python` 和 `game_create_human` 会在编辑器启动之前拒绝，并要求 agent 询问用户是转换项目，还是在项目的副本上工作。用户同意后，带有 `convert: true` 的调用会把正在运行的版本写入项目文件，与 Epic 的项目浏览器中的 **Convert in-place** 相同，之后的调用不再需要 `convert`。运行、游玩和打包旧版本的项目，以及为它列出编辑器的工具，都不需要转换，因为它们都不会保存项目的资产。任何工具都不会启动更新版本的项目，因为正在运行的引擎无法打开它的资产。没有指明版本的项目（例如属于从源代码构建的引擎的项目）按原样使用。

<a id="the-game"></a>
### 游戏

游戏是 [Godot 插件](../godot/README.zh.md#other-engines)的一次运行，每个 Session 一个，因此“游戏”标签页可以显示、游玩、暂停、单步执行和停止它，那里的**运行**会启动 Session 文件夹中的项目。它是项目在未烘焙引擎中的游戏，即 `UnrealEditor-Cmd -game`，带有只在编辑器中提供的 Python 模块。agent 启动的游戏静音，除非调用传入 `muted: false`；用户启动的游戏有声音。Unreal 不打开窗口，因此启动时若带有会打开窗口的参数，例如 `-log`、`-NoAgentMode` 或 `-run=`，启动会在任何程序运行之前失败；带有这类控制台命令的调用也是如此，例如 `ShowLog`、`help` 或 `DumpGPU`。会运行检查看不到的命令或选项的内容同样如此：参数 `EXEC=` 和 `-CmdLineFile=`、控制台命令 `exec` 和 `CheatScript`，以及 `Config/CommandLineAliases.ini` 中写有选项别名的项目（Unreal 启动时会用别名替换这些选项）；带有另一台计算机上路径的参数也会失败。

Mac 的桌面应用直接显示游戏自己的画面，无需复制。在 Windows 上，以及在任何系统的浏览器中，“游戏”标签页改为绘制游戏发送的帧：每秒 `streamFps` 帧，最宽 `streamMaxWidth`；在速度跟得上时为无损，由 `godot` 行的 [`streamLossless`](../godot/README.zh.md#use-this-package) 决定。在 Apple M5 Max 上，一个 1280x720 的游戏每秒发送约 40 帧。

项目第一次启动时会编译它绘制所用的每个着色器，期间游戏静止不动：在 Apple M5 Max 上，着色器缓存为空时，第一人称模板用了 3 分 36 秒，下一次启动用了 9 秒。连续 20 帧不缺任何内容后，或总共 60 帧后，游戏才算开始运行。

`wait` 是游戏时间；游戏暂停时（包括被它自己的代码暂停时）则是实际时间，因为暂停时游戏时间不会流逝。等待、输入和图片都有实际时间的时限，某一帧超过一秒时，例如加载地图的那一帧，游戏会把超出的时间加到时限上。输入到达时限的步骤会失败，结果写明它的事件有多少已送达。

<a id="the-editor"></a>
### 无窗口编辑器

`unreal_tools`、`unreal_edit` 和 `unreal_python` 为每个项目使用一个无窗口编辑器，它在 13 到 20 秒内启动，并为下一次调用保留。同一项目的调用依次等待，也会等待编辑器完成它为已取消的调用所做的工作。角色的导入或组装可能持续到 `humanTimeoutMs`，因此取消它时会直接结束编辑器，并删除届时已保存的该角色的资产。如果编辑器中还有其他调用未保存的更改，它会保留并完成该角色，完成的角色会留在项目中；原本需要等待它的调用会立即失败并说明原因，以及可以用带 `editor: true` 的 `unreal_stop` 结束它。失败的导入会以同样的方式清理，失败原因会引用 Unreal 最后记录的错误。自行失败的组装会保留其资产，失败原因会提示检查它们，因为到之后的调用时，其他资产可能已经引用它们。其余遗留资产（例如编辑器中有未保存的更改时，被取消后又失败的组装所留下的，或导入过程中应用结束所留下的）会在下一次创建该角色之前删除；编辑器中有未保存的更改时，该次调用会要求先保存项目。角色文件夹中的 `.wasd-unfinished` 文件标记这些资产，没有该文件的文件夹都不会被删除。因此同一调用总能再次导入已完成的 GLB，或重新组装 MetaHuman。编辑器在 `editorIdleMs` 内没有调用时结束，也会由 `unreal_stop` 结束；已有 `maxEditors` 个编辑器运行（正在结束的编辑器在其进程消失前也计入）而另一个项目需要编辑器时，最久未用的一个会结束；如果它们都在工作，则调用失败。`unreal_stop` 要等编辑器的进程消失后才返回，编辑器已经在结束时也是如此，因此 Unreal Editor 或构建这时就可以使用该项目。编辑器把读过的资产保留在内存中，保存时会覆盖磁盘上的资产，因此如果项目在它不知情时发生改变，下一次调用会在编译 C++ 代码后重新启动编辑器：项目文件、`Config/` 下的文件、资产或关卡自上次调用以来被更改、新增或删除（例如因为用户撤销了一个轮次，或在 Unreal Editor 中保存），或者 `Source/` 下的文件自其代码编译以来被更改、新增或删除。项目插件中的此类文件也算在内，而链接（例如放在别处的插件的链接）按其指向的内容计算。为此，每次调用在工作前后都会查看每个此类文件的大小和时间，在 Apple M5 Max 上查看 38,000 个资产每次约需三分之一秒。每次调用都会保存所有改变的资产和关卡，除非传入 `save: false`；结果写明保存了什么，以及什么不在磁盘上。

Windows 会锁定正在运行的程序的库，因此构建项目的 C++ 代码或打包的游戏之前，如果项目在无窗口编辑器不知情时发生了改变，会先结束该编辑器。

用户可以同时在 Unreal Editor 中打开该项目；那个编辑器不会注意到它已打开的关卡发生的改变，并且两者写入相同的文件。在 Windows 上，这样的项目的 C++ 代码在用户于那里关闭项目之前无法编译，失败的构建会说明这一点。

<a id="packaging"></a>
### 打包

`unreal_package` 用 Unreal 自己的工具构建、烘焙和暂存项目，并把游戏放在项目文件夹旁边名为 `<project folder> builds` 的文件夹中，或调用指定的文件夹中。在 Mac 上，它是应用 `<Project>.app`。在 Windows 上，它是文件夹 `<Project>`，玩家需要整个文件夹：启动游戏的 `.exe`、游戏的文件，以及 Microsoft 为游戏所需的库提供的安装程序，缺少这些库时游戏会启动它。构建失败时，之前的游戏保持不变；在 Windows 上，之前打包的游戏仍在运行时也是如此，调用会说明这一点。新游戏只替换之前打包的游戏：如果它在某个文件夹中会取代项目本身或其他任何内容，调用会拒绝该文件夹。打包的游戏不含 WASD Engine 的任何内容。

游戏在其位置旁边的隐藏文件夹（例如 `.package-1f3a9c`）中组装，新项目则在 `.new-project-1f3a9c` 这样的文件夹中组装。工作完成、失败或被取消时，插件会删除该文件夹；WASD Engine 关闭时也会删除它，并为此最多等待 `stopGraceMs` 的两倍。崩溃会把该文件夹留在那里，其中最多可能有数 GB 的内容。插件在制作下一个游戏或项目之前，不论放在哪里，都会先清理：如果崩溃使之前的游戏没有回到自己的位置，而那里现在没有其他内容，就把它放回去，然后删除其余内容。它通过 `<dataRoot>/work/` 中的记录找到这些文件夹，每条记录在其工作进行期间都被锁定，因此另一个 Host 中的工作不受影响，使用其他数据文件夹或在其他电脑上进行的所有工作也不受影响。每个这样的文件夹中都有一个 `.gitignore`，使它不进入项目的版本和用户的 Git 仓库。

自有构建版本使用预先编译好的游戏程序烘焙和暂存蓝图游戏。在 Windows 上，插件会检查 `<Project>.exe` 启动程序、预编译的游戏可执行文件和 Microsoft 可再发行组件。请将这些文件和烘焙后的游戏数据保存在一起。WASD Engine 不会为 Windows 游戏签名。

在 Mac 上，插件组装应用时会生成 `Info.plist` 文件，其中带有游戏的名称，以及项目的 `Config/DefaultEngine.ini` 中 `[/Script/MacTargetPlatform.XcodeProjectSettings]` 下的 `BundleIdentifier` 指定的标识符；程序是 `Contents/MacOS/<Project>`，暂存的文件位于 `Contents/UE` 下；应用带有不含身份的签名和 Epic 的沙盒授权。这样的游戏需要搭载 M2 或更新芯片、运行 macOS 15 的 Mac，因为 Epic 的模板面向着色器模型 6。

游戏没有开发者签名。下载它的 Mac 会拒绝运行它，直到用户用 Apple 开发者账户签名并由 Apple 公证；Windows 会向下载它的玩家警告发布者未知。游戏包含 Unreal Engine，因此用户出售游戏时需要向 Epic Games 支付什么，由 Epic Games 的许可条款决定。

<a id="exports"></a>
### 导出

[WASD Engine 插件](../wasd-plugins/README.zh.md#unreal-releases)通过 `ctx.godot.exportDesktop()` 与 `ctx.godot.exportWeb()` 分享和发布 Unreal 游戏，这两个方法把项目交给本插件。Windows 或 macOS 导出生成一个文件 `<Project>.zip`，其中是应用，或顶层带有 `.exe` 的 Windows 游戏；浏览器导出生成一个顶层带有 `index.html` 的文件夹。两者都是供玩家使用的构建，不带控制台和日志。游戏在 `<dataRoot>/exports` 中组装，而不是在项目旁边，因为云服务可能会同步那里；在新的导出完成之前，之前的导出保持不变。

| 引擎 | 在 Mac 上 | 在 Windows 上 |
|---|---|---|
| WASD Engine 自己的构建版本 | macOS、Windows 与浏览器 | Windows 与浏览器 |
| 来自 Epic Games 的 Unreal Engine | macOS；浏览器需要 Epic 的浏览器部分 | Windows；浏览器需要 Epic 的浏览器部分 |

自有构建版本借助附加组件为其他系统导出，附加组件包含该系统的游戏程序、暂存其游戏的规则，以及编译其着色器的程序。构建版本的清单在 `targets` 下列出附加组件，插件把它们与构建版本一起安装。如果已有的构建版本缺少清单列出的某个附加组件，插件会在 Host 的每次运行中为选择了 Unreal 的用户在后台尝试下载一次，其间构建版本仍可使用。导出会下载仍然缺少或来自另一个发布版本的附加组件，加入正在进行的下载，并说明出错的原因。[BUILD.md](../../../wasdengine/unreal/BUILD.md) 说明如何制作附加组件。这台电脑无法完成的导出在构建任何内容之前就失败，代码为 `GAME_EXPORT_UNAVAILABLE`，消息说明原因以及如何改变这种情况；发布会略过这样的平台。如果项目打开的某个插件只在附加组件的游戏程序中没有代码，也是如此。

来自 Epic Games 的引擎制作浏览器游戏需要两项下载。用户在 Epic Games Launcher 中添加 Epic 的浏览器部分：依次选择 **Develop**、**Tools**、**Launch** 旁边的“…”按钮、**Manage modules and plugins**、**Modules** 下的 `platform_Wasm`，再选择 **Modify**。用户还要按照 [Epic 的指南](https://dev.epicgames.com/documentation/unreal-engine/packaging-your-project-for-webassembly)安装 6.0.10 版的 Emscripten SDK，把环境变量 `WASM_EMSDK_ROOT` 设为它的文件夹（在 Mac 上写入 `~/.zprofile`），然后重新启动 WASD Engine。即使游戏没有需要编译的代码，Unreal 也会要求这个 SDK。自有构建版本的附加组件两者都不需要。

在 Mac 上制作的 Windows 游戏需要支持 DirectX 12 与着色器模型 6.6 的显卡，因为 Mac 不编译 DirectX 11 的着色器。只有在 Windows 上，Unreal 才会把要启动的程序和图标写入顶层的启动程序；在其他系统上由本插件写入。浏览器游戏需要 WebGPU，以及用 Epic 指南所列标头隔离其页面的服务器（WASD Engine 的网站就是如此），并且没有 Nanite 几何体、虚拟阴影贴图或硬件光线追踪。它的页面把游戏保存在玩家的浏览器中，供下次访问使用，而 Safari 一次最多读取已保存文件的约 100 MB，小于游戏程序的大小。因此本插件会在页面的 `sw.js` 中加入几行代码，让 Safari 分段读取大文件。

### 连接的 agent

provider `unreal` 通过 [WASD Engine 的 MCP 服务器](../game-mcp/README.zh.md)提供这九个工具。每个工具都接受 `project`，即一个绝对路径，后续调用默认使用它；以及 `session`，一个名称，让共用同一连接的 agent 各有自己的游戏；`unreal_package` 的 `folder` 可以相对于项目的文件夹。插件尚未编译或正在编译时，provider 也报告 `ready`，因为调用会等待它完成。Epic Games Launcher 安装引擎或 WASD Engine 下载它的构建版本期间，它是 `starting`；缺少引擎或编译器时，或用户接受 Epic 的许可条款之前，它是 `unavailable`，并写明用户必须做什么。

### 失败代码

预期的失败是 `UnrealError`，其消息说明该做什么：

| 代码 | 何时出现 |
|---|---|
| `UNREAL_ARGUMENT` | 参数无法使用，例如在 WASD Engine 自己的构建版本上使用 C++，或 Epic 许可条款的版本或关于导出游戏的提示不是当前的 |
| `UNREAL_UNAVAILABLE` | 缺少 Unreal Engine、Xcode 或 Visual Studio、没有选定不在 `/Applications/Xcode.app` 的 Xcode、用户没有为 WASD Engine 自己的构建版本接受 Epic 的许可条款、引擎正在安装、下载或不完整、WASD Engine 的插件没有编译成功或位于 Unreal 会误读的路径、这台电脑不能运行 Unreal，或插件已停止 |
| `UNREAL_PROJECT` | 文件夹中没有项目、该文件夹不能放入新项目、Unreal 会误读其路径、项目属于更新版本的 Unreal Engine、用户还没有同意转换就要更改旧版本的项目，或 WASD Engine 自己的构建版本不能运行或打包该项目 |
| `UNREAL_BUILD` | 项目的 C++ 代码没有编译成功（附带编译器的错误）、游戏没有打包成功，或它的应用没有签名成功 |
| `UNREAL_EDITOR` | 无窗口编辑器没有启动、打开了其他项目、已经结束、拒绝了请求，或仍在完成一个已停止的调用的角色 |
| `UNREAL_NOT_RUNNING` | Session 没有正在运行的 Unreal 游戏，或游戏在启动时结束（附带其日志的末尾） |
| `GAME_EXPORT_UNAVAILABLE` | 这台电脑无法为该平台[导出](#exports)游戏 |

### 进程可以访问的内容

每个游戏和编辑器都通过回环端口，用各自的随机 token 连接到本插件，并在该连接结束时退出。没有出示 token 的连接，会在游戏或编辑器出示 token 时结束，或在其启动失败时结束。在此之前没有时限会结束它：编辑器只有在能够接受调用时才出示 token，对大型项目来说是在连接数分钟之后。每个编辑器最多有 8 个连接这样等待，因此其他程序无法让连接越积越多；如果来过更多连接而启动失败，失败消息会说明这一点。编辑器自己的 MCP 服务器会不经密码回应电脑上的任何程序，因此保持关闭；编辑器发送给 Epic Games 的使用统计，以及它在网络上对其他 Unreal 程序的查找，也保持关闭。构建工具只在这台电脑上编译，不请求其他电脑帮忙。Unreal 会把崩溃和 C++ 代码中失败的检查（`ensure`）报告给 Epic Games。WASD Engine 启动的游戏或编辑器在加载 WASD Engine 的插件之后不会报告这两者，而插件在项目自己的代码运行之前就已加载。其余会报告的部分遵循用户在 Unreal Editor 偏好设置 **Privacy > Bug Reports** 中的选择，在用户关闭之前，报告是开启的：为打包烘焙游戏的编辑器、会报告自身崩溃的缓存服务器，以及项目可以开启的卡死检测（`HangDuration`）。Unreal 的构建工具不报告任何内容，WASD Engine 自己的构建版本不含发送这类报告的程序。编辑器会自行联系 Epic Games 的在线服务，这是为了它的 Fab 插件，该插件的工具可以查找 Epic 商城中的资产并添加到项目中；游戏不会联系。每个游戏和编辑器都会在电脑的所有网络接口上监听 Unreal 自带的性能分析器 Unreal Trace 的命令，使用端口 1985，该端口被占用时则使用随机端口。没有选项可以关闭这一监听，带控制台和日志打包的游戏也会这样监听。Unreal 的输出及其工具的结果会发送给 Session 使用的模型；这方面参见 [Epic Games 的许可条款](#epics-license)。

<a id="epics-license"></a>
### Epic Games 的许可条款

用户安装 Unreal Engine 时接受 Epic Games 的许可条款，这些条款也适用于用户通过 WASD Engine 对它的使用。WASD Engine 自己的构建版本在下载之前，在引擎卡片上请用户接受它，卡片链接 2026 年 12 月 10 日版的协议；只有用户能接受，协议第 2 条把通过 AI agent 下载或使用引擎也算作同意。构建版本在该卡片上和 `unreal_run` 的结果中自称是独立于 Epic Games 维护的 Unreal Engine 分支，正如第 7 条的要求，并附带协议和一份声明。发布它有 [`BUILD.md`](../../../wasdengine/unreal/BUILD.md#release) 列出的条件。每次启动时，引擎供 agent 使用的工具都会输出：它们发送给语言模型的内容是 Epic 的“Licensed Technology”，用户必须确保模型的提供方不用它训练。它们援引《Unreal Engine 最终用户许可协议》第 6(e) 条，而 2026 年 12 月 10 日版的协议没有这一条。桌面应用的分发内容不含引擎的任何部分，只含 `plugin/`，即本包自己的插件的源代码。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

本包有两个部分。TypeScript 部分查找引擎、编译、启动进程并定义工具。C++ 部分位于 `plugin/`，是每个游戏和编辑器用 `-PLUGIN=` 加载的 Unreal 插件，因此没有项目列出它。它连接到命令行指定的端口，并使用 [Godot runner](../godot/README.zh.md#understand-the-implementation) 的 harness 协议第 3 版：先发送带 token 的 hello，之后每帧一条 JSON 消息。编辑器的 hello 还指明它打开的项目：C++ 部分发送项目文件的路径时用该路径，否则用项目的名称；如果编辑器打开的不是为其启动它的项目，TypeScript 部分会结束它。

在游戏中，C++ 部分回应 `input`、`wait`、`step`、`pause`、`resume`、`screenshot`、`stream`、`pace`、`cancel`、`eval` 和 `quit`，并像 Godot runner 一样计算帧数、游戏时间和时限。在 Mac 上，它把游戏绘制到桌面应用的窗口无需复制即可显示的 surface 中，所用的 macOS layer 与 Godot 游戏相同；在 Windows 上，它绘制到自己的纹理中。对不显示 layer 的每个窗口，它发送从显卡读回并编码的帧。它通过 Unreal 的界面框架 Slate 按键并移动游戏自己的指针，因此从不读取或移动电脑的指针。在 Mac 上，Unreal 自己的平台应用程序仍会触及电脑的指针。Epic 的 CommonInput 把这个指针交给游戏后（每当玩家从手柄转向鼠标，它都会这样做），Unreal 会让它随游戏的指针移动，并把它限制在游戏中；CommonUI 或游戏隐藏它之后，每当游戏放开捕获的鼠标，Unreal 都会把它放回自己最后看到它的位置，即使另一个程序在前台也是如此。因此插件给 Slate 一个自己的平台应用程序，它把指针和捕获鼠标时的高精度鼠标模式留在游戏内，并把其他所有调用转交给 Unreal 的平台应用程序。在 Windows 上，它向系统请求全速运行和精确的计时器，因为 Windows 只向用户看得见或听得到的程序保证这些。`eval` 运行 Python，或像玩家输入那样运行控制台命令，因此也能用到作弊命令以及玩家的对象标记为 `Exec` 的函数。值中超过 2^53 的整数以其数字的字符串返回，非有限的数以 `null` 返回。在编辑器中，它回应 `tools`、`tool`、`eval` 和 `quit`：前两个转到 Unreal 的 toolset registry，即 Epic 自己的 agent 支持所用的工具列表。编辑器的 `eval`，以及 Unreal 自己的、会运行调用方代码的工具（例如 `execute_python`），在代码运行前后查看已打开关卡的每个 actor，并把代码改动过的每个 actor 所在的文件标记为已更改，因为代码直接调用的 Unreal 函数不会通知编辑器。代码在此期间保存、加载或编译的内容从那时起重新计算，只被读取、加载或卸载的 actor 保持原样。任何保存都无法保留的更改会在日志中成为一条指明该 actor 的警告。每次调用的保存会跳过这一切。`quit` 之后，进程在 20 秒内结束，退出卡住时也是如此。游戏和编辑器都不会在其他程序中打开网页或文件，例如 `DumpShaderStats` 的表格或 `DumpGPU` 的文件夹。

在 Mac 上使用 WASD Engine 自己的构建版本时，每个进程的 `DEVELOPER_DIR` 都指向构建版本中替代 Xcode 的程序之一，见 [`BUILD.md`](../../../wasdengine/unreal/BUILD.md#building-on-macos)。使用用户安装的 Mac 引擎时，只有系统没有指向任何 Xcode，每个进程才会得到这个变量，它指向 `/Applications/Xcode.app` 的 `Developer` 文件夹：Unreal 的构建工具、游戏和编辑器，以及它们启动的着色器编译器，都向系统询问 Xcode 的文件夹，并优先采用该变量。每次启动都会重新询问系统，因为用户可能在 WASD Engine 运行期间选定另一个 Xcode。

在两个平台上，每个游戏和编辑器都以 `-AgentMode` 启动，它使 Unreal 不打开窗口、对话框、启动画面、Dock 图标或任务栏条目；还带有 `-stdout`，它把日志输出到 stdout。插件从中读取 C++ 部分无法发送的错误，例如带有原因和调用栈的崩溃，以及失败时引用的内容。C++ 部分的一个小模块在项目的代码之前加载，并选用 Unreal 为没有窗口的程序准备的错误设备：通常的错误设备在崩溃后会反复显示鼠标指针，直到它可见，而在 Mac 上，只要另一个程序隐藏着指针，这就永远不会结束；在 Windows 上，它还会把错误复制到剪贴板。这个模块还使崩溃不经过 Unreal 的崩溃报告程序，并且只在进程崩溃时才这样做：如果某个进程在启动时用选项决定这一点，它会重新启动与用户的编辑器共用的缓存服务器。Unreal 的构建工具启动的程序（例如为打包烘焙游戏的编辑器）通过环境变量继承该模式，因此也不显示对话框。工具和“游戏”标签页显示的日志包含蓝图的输出、`LogTemp`、项目自己的 C++ 代码声明的类别，以及引擎的错误和警告（包括 Python 的），但不含关于编辑器自身功能、加载耗时的警告，也不含关于声音设备采样率的警告：在 Mac 上每次启动都会报告无法读取它，而声音正常播放。C++ 代码中失败的检查是一条带有调用栈的记录。

| 文件 | 作用 |
|---|---|
| [`src/index.ts`](src/index.ts) | 配置、引擎在“游戏”标签页与引擎选择中的注册，以及用户选择 Unreal 期间的工具 |
| [`src/platform.ts`](src/platform.ts)、[`src/developer-tools.ts`](src/developer-tools.ts) | Unreal 在 Mac 与 Windows 电脑之间的所有差别，以及查找 Xcode 或 Visual Studio |
| [`src/installation.ts`](src/installation.ts) | 哪个引擎运行游戏及其可用程度、旁边的自有构建版本的进展、对引擎与编译器的等待、编译好的插件，以及对 Epic 许可条款的接受 |
| [`src/creator.ts`](src/creator.ts) | 在安装和创建角色时检查 Creator 插件及本地 Core Data |
| [`src/own-build.ts`](src/own-build.ts)、[`src/own-project.ts`](src/own-project.ts) | 查找、下载和安装 WASD Engine 自己的构建版本，以及它能运行和打包的项目 |
| [`src/views.ts`](src/views.ts) | 引擎卡片和“游戏”标签页所显示的安装状态 |
| [`src/engine.ts`](src/engine.ts) | 在 Epic Games Launcher 的记录中查找已安装的引擎 |
| [`src/launch.ts`](src/launch.ts) | 游戏与编辑器的命令行 |
| [`src/project.ts`](src/project.ts)、[`src/project-release.ts`](src/project-release.ts)、[`src/templates.ts`](src/templates.ts) | 查找与读取项目、改变的文件、项目所属的 Unreal Engine 版本，以及用模板创建新项目 |
| [`src/build.ts`](src/build.ts)、[`src/build-tools.ts`](src/build-tools.ts)、[`src/command.ts`](src/command.ts) | 编译项目的 C++ 代码、打包，以及运行 Unreal 的构建工具 |
| [`src/export.ts`](src/export.ts)、[`src/targets.ts`](src/targets.ts)、[`src/launcher.ts`](src/launcher.ts)、[`src/page.ts`](src/page.ts) | 供玩家使用的导出、借助自有构建版本的附加组件可以打包的系统、由 Mac 打包的 Windows 游戏的启动程序，以及浏览器游戏的页面得到的内容 |
| [`src/work-folders.ts`](src/work-folders.ts) | 组装游戏和新项目的隐藏文件夹，以及崩溃在其中留下的内容 |
| [`src/editor.ts`](src/editor.ts)、[`src/connection.ts`](src/connection.ts)、[`src/toolsets.ts`](src/toolsets.ts) | 无窗口编辑器、它们的回环连接，以及对编辑器工具的搜索 |
| [`src/game-tools.ts`](src/game-tools.ts)、[`src/play.ts`](src/play.ts)、[`src/input.ts`](src/input.ts)、[`src/game.ts`](src/game.ts) | 创建、运行和测试游戏的工具 |
| [`src/editor-tools.ts`](src/editor-tools.ts) | 使用编辑器的工具，以及 `unreal_package` |
| [`src/report.ts`](src/report.ts)、[`src/log.ts`](src/log.ts)、[`src/pictures.ts`](src/pictures.ts) | 结果中的错误与警告、Unreal 所输出日志中的错误，以及图片 |
| [`src/mcp.ts`](src/mcp.ts)、[`src/prompt.ts`](src/prompt.ts) | 面向连接的 agent 的 provider，以及两类 agent 的指南 |
| [`plugin/Source/WasdEngine/Private/`](plugin/Source/WasdEngine/Private) | C++ 部分：连接、游戏与编辑器的请求、画面、输入、日志和 Python |
| [`plugin/Source/WasdEngineStart/Private/`](plugin/Source/WasdEngineStart/Private) | C++ 部分中在项目的代码之前加载的模块 |
| [`wasdengine/unreal/`](../../../wasdengine/unreal) | WASD Engine 自己的构建版本如何制作、打包和发布 |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

以下页面介绍本插件所依赖的服务。

- [game-engines](../game-engines/README.zh.md)——引擎选择、它在桌面引导中的步骤，以及它在设置中的行。
- [godot](../godot/README.zh.md#other-engines)——Unreal 游戏与 Godot 游戏共用的运行、“游戏”标签页和 harness 协议。
- [game-mcp](../game-mcp/README.zh.md)——面向连接的 agent 的 MCP 服务器。
- [游戏工具子系统页面](../../../docs/subsystems/gamedev.zh.md)——各游戏工具如何配合。
- [`tests/unreal-engine.e2e.ts`](tests/unreal-engine.e2e.ts)——在真实的 Unreal Engine 上运行这些工具。
- [`wasdengine/unreal/BUILD.md`](../../../wasdengine/unreal/BUILD.md) 和 [`tests/own-build.e2e.ts`](tests/own-build.e2e.ts)——WASD Engine 自己的构建版本，以及在它上面运行这些工具。

-----

<a id="model-experience"></a>
## 模型体验

### 系统提示词

#### 模型可见内容

当用户的引擎选择包含 Unreal 时，`unreal` 段落（标题为 `# Unreal Engine`）说明工具的用途、工作的顺序、用哪个工具导入资产、绝不手写二进制资产、Unreal 的单位、第一次启动需要多久、用哪些工具分享游戏、Epic 的许可条款要求在游戏制作人员名单中写入的声明，以及 Unreal 游戏在 WASD Engine 中不能做什么。

##### `unreal` 段落

```markdown
# Unreal Engine
The unreal_* tools make, edit, run, and test Unreal Engine 5.9 games: a folder with a .uproject file. Everything runs on the user's computer without a window, and the game plays in the Game tab, where the user watches and plays it.
1. Start a new game with unreal_project: pick the template closest to it. Its level, character, camera, and input work at once, so change them instead of making your own.
2. Change levels, actors, Blueprints, materials, and UI with the editor: unreal_edit runs its own tools, which unreal_tools finds, and unreal_python runs Python with the unreal module, for loops and for what the tools lack. Both save what they changed. They change a project of an older Unreal Engine only with convert true, once the user agreed to convert it. Never write .uasset or .umap files yourself: they are binary. Edit Config/*.ini and C++ files as text; the editor starts again with them by itself.
3. Make people with game_create_human, when you have it: it builds, rigs, and imports one in a call. Use the MetaHuman Blueprint or MakeHuman mesh that it returns, and animate the facial morphs of a MakeHuman mesh, such as jawOpen, eyeBlinkLeft, and mouthSmileRight. Bring in other models, textures, and sounds you made or downloaded as .glb, .png, and .wav files, with unreal_python, whose code parameter shows how.
4. Write the game's logic in Blueprints through unreal_edit. Use cpp true only with an external Unreal Engine and Xcode or Visual Studio. The managed build supports Blueprints only. In a C++ project put classes under Source. The next run or edit compiles them and reports the compiler's errors.
5. Test with unreal_play: it restarts the game when files changed, then plays your steps with keys, mouse, and code, and shows the shots. Test a whole feature per call and fix every error it reports. unreal_run only starts the game.
Unreal measures in centimeters, with Z up and X forward; rotations are roll, pitch, yaw in degrees. The first start of a project takes minutes while shaders compile; later ones take seconds.
To share the game, use wasd_release_game, which gives it a link, or wasd_export_desktop and wasd_export_web, which make the files that players get, when you have them. unreal_package builds the game for this computer's own system alone, for example to try it with the console and the log. When the game has credits, Epic's license wants both of these in them, with the game's name and the current year: "<name> uses Unreal® Engine. Unreal® is a trademark or registered trademark of Epic Games, Inc. in the United States of America and elsewhere." and "Unreal® Engine, Copyright 1998 - <year>, Epic Games, Inc. All rights reserved." Unreal games cannot use WASD Engine's Godot add-ons or multiplayer servers, or be exported for phones.
```

#### Token 影响

该段落约 2,800 个字符。

#### KV Cache 影响

该段落是静态的，因此会留在缓存的系统提示词中；用户更改引擎选择时会增加或移除它，下一次请求随之开始新的前缀。

### 工具声明

#### 模型可见内容

上面的九个 `unreal_*` 工具，每个都带有可选的 `project`。`unreal_play` 描述步骤中的事件（用 Unreal 的名称按键、移动鼠标、使用手柄摇杆或输入文字）以及 Python 和控制台步骤。`unreal_python` 给出导入文件的代码（会把共用一个骨架的网格体合并为一个），两者都说明 Python 如何改变正在运行的游戏。`unreal_edit` 和 `unreal_python` 接受 `convert`，它只用于用户同意转换旧版本 Unreal Engine 的项目之后。连接的 agent 看到相同的工具，其中 `project` 是绝对路径，对 `unreal_project` 为必填，并多出 `session`。

#### Token 影响

这些声明约 12,500 个字符的 JSON，面向连接的 agent 时约 15,000 个；provider 的那一行和第一步中提到 `unreal_project` 的部分为 MCP 服务器的指令增加约 100 个字符，它的指南约 3,200 个字符，出现在 `plugin` 为 `unreal` 的 `search_game_tools` 结果中。

#### KV Cache 影响

这些声明是静态的，因此会留在缓存的工具前缀中，直到用户更改引擎选择而增加或移除它们。

### 工具结果

#### 模型可见内容

结果用一行说明发生了什么，例如 `HillRun runs in Unreal Engine 5.9.0, map /Game/ThirdPerson/Lvl_ThirdPerson, at 1280x720, muted.`，随后是游戏或编辑器新的错误与警告，最多 12 条不同的，并写明每条记录了多少次。`unreal_play` 列出各步骤及其值和输出的行，`unreal_edit` 列出各次调用及其结果，两者都写明失败后有多少没有运行。某一步的等待因游戏暂停而用了实际时间，或到达时限而结束时，该步骤之下或 `unreal_run` 的结果中会有一行说明。改变项目的结果写明保存的资产和不在磁盘上的资产。游戏的图片是一张 JPEG，每边最多 1,568 像素，多次截图是其中的编号图块；编辑器工具返回的图片是 PNG 文件，一次 `unreal_edit` 最多 4 张，跨其各次调用编号。编译失败时引用编译器的错误，游戏或编辑器结束时引用其日志中最后的错误，或最后几行。会更改旧版本 Unreal Engine 的项目的调用会失败，并写明要问用户什么。

#### Token 影响

步骤的值最多 1,500 个字符，编辑器工具或脚本的结果最多 4,000 个，列出的每条错误最多 600 个；一次日志读取最多 500 条，每条 1,000 个字符，调用没有要求更多时为 50 条。`unreal_tools` 最多列出 60 个工具，调用没有要求更多时为 12 个。

#### KV Cache 影响

在对话中只追加。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

这些限制说明 Unreal 游戏在 WASD Engine 中能做什么；它们是当前包约束。

- **还没有在带有显卡的 Windows 电脑上试过任何游戏**：自有构建版本的插件已为 Windows 编译，该版本在一台没有显卡、因而不能运行游戏的 Windows 电脑上安装并导出过游戏。spec 用一个替代的引擎模拟两种系统；e2e 测试在 Mac 上运行，在那里覆盖了 Windows 所用的构建工具启动方式和流式传输的画面。
- **两种电脑**：在 Linux、Intel Mac、运行 macOS 13 的 Mac 和采用 ARM 处理器的 Windows 电脑上，引擎为 `unsupported`。
- **自有构建版本只支持蓝图游戏。** C++ 项目和自有构建版本未包含的插件需要外部引擎。发布构建版本前，请阅读[发布要求](../../../wasdengine/unreal/BUILD.md#release)。
- **构建版本未在 M1 和 macOS 14 上测试**：这样的 Mac 用着色器模型 5 和 Metal 源代码运行游戏，而测试只在运行 macOS 27 的 Apple M5 Max 上玩过游戏；它打包的游戏需要 M2 和 macOS 15。
- **对 Epic 许可条款的接受只保存在这台电脑上**：WASD Engine 不在其他地方保留它的记录。
- **Windows 防火墙可能就 Unreal 询问**：Unreal 会启动 `zenserver`，即电脑上所有 Unreal 程序共用的缓存，Windows 可能会询问用户是否允许网络上的其他电脑访问它。对运行游戏和编辑器并监听 Unreal Trace 的 `UnrealEditor-Cmd.exe`，它也可能这样询问。无论如何回答，游戏和编辑器都能工作，因为它们在同一台电脑上访问该缓存。
- **一个版本**：本插件使用 Unreal Engine 5.9。其他版本需要 `engineVersion` 和能与之编译的 C++ 部分；toolset registry 和 `-AgentMode` 是 5.9 新增的。
- **转换项目后不能还原**：`convert: true` 只更改项目文件中的版本。资产会在调用更改并保存它们时逐个跟进：Unreal Engine 5.9 仍按原样打开其余资产，而旧版本的引擎无法打开任何已保存的资产。只有转换之前的项目副本，或其历史记录中更早的版本，仍能在旧版本中使用。对于没有指明版本的项目，WASD Engine 无法得知调用是否会转换它的资产，因此不会询问。
- **没有手机版本、扩展或多人游戏服务器**：Unreal 游戏不能导出为手机版本，不能使用 WASD Engine 的 Godot 扩展或多人游戏服务器，也不能用 `godot_record` 为开发日志录制。发布之前，没有任何程序在浏览器中观察它们的浏览器构建，而 WASD Engine 插件会这样检查 Godot 的构建。
- **浏览器游戏只在 Mac 上运行过，使用的是 Chrome 和 Safari 的引擎**：用模板 `third_person`、`first_person` 和 `vehicle` 创建的游戏在 Chrome 中运行过，其中第一个还在另一个页面里运行过，使用过 Unreal 面向浏览器的两种渲染器，也运行过在 Windows 电脑上导出的版本。第一个还在 Safari 27.3 的引擎中反复启动过。Edge、Firefox 和手机未经测试。Epic 称其在 Unreal Engine 5.9 中对浏览器的支持为预览版。
- **来自 Epic Games 的引擎制作的浏览器游戏缺少声明**：Unreal 只加入其中一项。引擎中的 `Engine/Platforms/Wasm/Docs/THIRD-PARTY.md` 列出了游戏必须附带其声明的软件；用自有构建版本的附加组件制作的游戏附带全部声明。
- **不能测量性能或声音**：`unreal_play` 可以运行 `stat` 控制台命令，但没有工具像 `godot_performance` 和 `godot_audio` 那样分析游戏或捕获它的声音。
- **Mac 上的崩溃不指明项目的函数**：在崩溃的调用栈中，Mac 版 Unreal 为项目自身 C++ 代码的每个函数只打印一个空行，因此 agent 只能看到原因和引擎的函数。未通过的检查（`ensure`）的调用栈则两者都有。
- **只有 Mac 能制作 Mac 游戏**：在 Mac 上，只有 WASD Engine 自己的构建版本能借助附加组件，用不含 C++ 代码的项目制作 Windows 游戏。
- **游戏没有签名**：用开发者证书签名，以及为 Mac 公证，由用户完成。
- **项目第一次启动需要数分钟**：“游戏”标签页说明游戏正在启动以及为什么可能需要数分钟，但不显示进度，也没有任何内容提前编译着色器。
- **编辑器打开非常大的世界很慢**：无窗口编辑器会加载 World Partition 关卡的所有对象，因为工具和脚本看不到它没有加载的对象。对于大到无法这样加载的世界，请在 `engineArgs` 中加入 `-ini:EditorSettings:[/Script/WorldPartitionEditor.WorldPartitionEditorSettings]:bEnableLoadingInEditor=True`，之后由 agent 自己加载各个区域。
- **只有游戏项目文件夹中的项目有历史记录和备份**：WASD Engine 只为在它的某个游戏项目的文件夹中创建的 Unreal 项目保留这两者，不为从其他位置打开的项目保留。
- **两个编辑器可能互相覆盖**：没有任何机制阻止用户自己的 Unreal Editor 与无窗口编辑器保存同一个资产，而在一次调用运行期间发生的改变会被当作无窗口编辑器自己的改变。
- **撤销一个轮次后，编辑器中可能仍有未保存的更改**：已取消的调用或带 `save: false` 的调用所做但未保存的更改会留在无窗口编辑器中，并由下一次调用保存；只有当撤销改变了磁盘上的文件时，编辑器才会重新启动，不再带有这些更改。
- **不检查编辑器所需的可用空间或内存**：无论有多少可用内存，无窗口编辑器都会启动；引擎和项目的缓存会在 Unreal 自己的文件夹中增长。在 Apple M5 Max 上，编辑器导入一个 `hero` 或 `cinematic` 角色时最多占用约 17 GB 内存，组装一个 MetaHuman 时约 24 GB。
- **引擎文件夹中的 Python 文件**：Unreal 自己的构建工具会在那里写入日志和编译后的 Python 文件，与用户自己运行它们时一样。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>面向维护者的工作背景——点击展开</summary>

将 `WASD_UNREAL_HUMAN_GLB` 设为 MakeHuman 为 Unreal 导出的 game 或 hero GLB 路径。测试会重启编辑器，对比已保存网格体与 GLB 的变形目标名称，并应用面部表情。安装原始的 Grace 预设后，设置 `WASD_UNREAL_TEST_CREATOR=stock` 可检查工具是否拒绝不完整的预设。设置为 `1` 可用已完成绑定并带有纹理的预设测试组装。两项 Creator 测试都需要 Core Data。

CI 的任何 runner 都没有 Unreal Engine，因此 spec 使用一个扮演它的程序 `tests/fixtures/fake-unreal.mjs`，CI 和桌面应用的打包都不编译 C++ 部分。修改 `plugin/` 后，请在真实的引擎上运行这些工具；第二个文件夹为下一次运行保留编译好的插件和着色器，用户自己的着色器缓存保持不变：

```bash
WASD_UNREAL_DIR='/Users/Shared/Epic Games/UE_5.9' WASD_UNREAL_CACHE_DIR="$HOME/Library/Caches/wasd-unreal-e2e" pnpm exec vitest run --config vitest.e2e.config.ts packages/gamedev/unreal/tests
```

在 Windows 的 PowerShell 中：

```powershell
$env:WASD_UNREAL_DIR = 'C:\Program Files\Epic Games\UE_5.9'; $env:WASD_UNREAL_CACHE_DIR = "$env:LOCALAPPDATA\wasd-unreal-e2e"
pnpm exec vitest run --config vitest.e2e.config.ts packages/gamedev/unreal/tests
```

在 Windows 上制作自有构建版本时，请先在构建机上按[构建要求](../../../wasdengine/unreal/BUILD.md#building-on-windows-x64)准备好模板和 Core Data 等文件。打开 x64 Visual Studio 开发人员命令提示符，在仓库根目录运行以下命令。

```powershell
py -3 -I -B wasdengine/unreal/build_windows.py --out C:\w --engine "C:\Program Files\Epic Games\UE_5.9" --install packages\gamedev\unreal\runtime
```

在 Windows 构建机和开发用的 Mac 上运行自有构建版本测试。测试通过回环服务器提供本地发布文件。保留已安装的引擎和编译器（测试会对插件隐藏它们，使游戏用自有构建版本运行），确保源码目录中没有 `runtime/`，以便测试下载流程。在 Windows 上使用上条命令创建的发布目录。

```powershell
$env:WASD_UNREAL_RELEASE_DIR = 'C:\w\release'
pnpm exec vitest run --config vitest.e2e.config.ts packages/gamedev/unreal/tests/own-build.e2e.ts
```

在 Mac 上，使用 `wasdengine/unreal/build.sh` 生成的发布文件。默认测试验证下载、解压和 Creator Core Data，不接受许可条款，也不启动 Unreal。要测试游戏和人物，请设置 `WASD_UNREAL_TEST_GAME=1` 并按[交互测试说明](../../../wasdengine/unreal/BUILD.md#check-both-builds)操作。

```bash
WASD_UNREAL_RELEASE_DIR="$HOME/unreal-build/release" pnpm exec vitest run --config vitest.e2e.config.ts packages/gamedev/unreal/tests/own-build.e2e.ts
```

工具和 Web 客户端的图片来自复制的帧，因此位置或大小错误的 layer 只会在桌面应用中显现：修改 `WasdGameViewMac.cpp` 后，请在那里查看“游戏”标签页。以参数 `-WasdNoLayer` 启动的游戏在 Mac 上也不使用 layer，因此它的“游戏”标签页显示 Windows 电脑得到的帧。

以下几点花了时间才弄清：

- 插件用引擎自带的 .NET 启动 AutomationTool 和 UnrealBuildTool。Epic 的脚本 `RunUAT` 和 `Build` 只设置 `build-tools.ts` 设置的环境，而 Windows 通过 `cmd.exe` 运行脚本，它会改变含有 `%`、`^` 或 `&` 的参数。
- 在 Windows 上，Unreal 会拒绝隐藏所属类成员的参数或局部变量，而 Apple 的编译器会接受。在文件的 include 之后加上 `#pragma clang diagnostic warning "-Wshadow-all"`，即可在 Mac 上找出它们。
- 用户打开的编辑器启用 Live Coding 时，UnrealBuildTool 会拒绝编译，除非传入 `-NoHotReloadFromIDE`。
- AutomationTool 的 `BuildCookRun -archive` 找不到没有 C++ 代码的项目的应用，却仍以代码 0 退出，因此 `build.ts` 从暂存文件夹中取应用。
- 从不到前台的窗口会使 Unreal 把游戏静音并降低帧率；C++ 部分自己报告焦点。
- 主线程静止五分钟的游戏会被 Unreal 结束，而第一次启动会超过这个时间；`-HangTimeout` 把它提高到 `startTimeoutMs`。
- 编辑器对 `tools` 的回应约 4 MB，因此连接在 hello 之后接受最大 64 MiB 的帧。
- Unreal 会把同一帧内收到的同一手柄轴的值相加，因此 C++ 部分在处理完该帧的事件后，每帧只发送每个轴一次。
- `.uproject` 或 `.uplugin` 文件一旦含有 ASCII 之外的字符（例如在说明中），Unreal 就会把它写成 UTF-16，因此 `files.ts` 按字节顺序标记读取文本文件，修改这些文件的代码则保留其编码和换行符。
- 项目开启了引擎所没有的插件时，Unreal 在启动时会一直等待，因此插件在启动 WASD Engine 自己的构建版本之前读取项目的插件列表。
- AutomationTool 把文件中写有 `"Modules"` 的项目（即使列表为空）当作带有 C++ 代码的项目，没有编译器时会在暂存阶段以退出代码 103 停止；新项目不带空列表。
- 蓝图项目启用其他插件时，Unreal 可能会生成临时 C++ 目标。对于 `Templates` 下的项目，Unreal 会跳过这一步。为了在没有编译器的情况下打包游戏，`build.ts` 在 Windows 上使用目录联接，在 Mac 上使用符号链接，将 `<work>/Templates/<Project>` 指向项目目录。
- `FAssetCompilingManager` 逐帧得知游戏需要哪些着色器、纹理和网格，因此 C++ 部分等待不缺任何内容的帧，而不是等待空的队列。时间性上采样器会把第一帧的零散亮点保留约 20 帧。

</details>
