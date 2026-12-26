# 在 WASD Engine 中使用 Unreal Engine

[English](unreal-engine.md) | 中文

**WASD Engine 提供的可选版本是 Unreal Engine 的一个分支，由 WASD Engine 独立于 Epic Games 维护。** 桌面应用的安装包不含 Unreal Engine。

## 选择 Unreal Engine

在初次设置时或在**设置 → 通用设置 → 游戏引擎**中选择 **Unreal Engine**。你需要一台运行 macOS 14 或更高版本且搭载 Apple 芯片的 Mac，或一台 Windows x64 电脑。WASD Engine 为两者都提供自己的版本，也可以使用你从 Epic 安装的 Unreal Engine。

要安装 WASD Engine 的版本，请阅读 [Epic 许可协议](https://www.unrealengine.com/en-US/eula/unreal)。如果同意，请在 Unreal Engine 卡片上选择**接受并安装**。WASD Engine 会在后台下载 Unreal Engine、MetaHuman Creator 核心数据，以及为其他系统构建游戏所需的内容。使用这个版本，你无需 Epic 账号、Epic Games 启动器或编译器就能用蓝图制作游戏。

如果你已经从 Epic 安装了 Unreal Engine 5.9，并在 macOS 上安装了 Xcode，或在 Windows 上安装了带有 C++ 工具的 Visual Studio，WASD Engine 会找到它，你可以立即开始。卡片也会提供 WASD Engine 的版本。安装该版本后，你的所有游戏都会用它运行，原有的安装保持不变。

如果项目包含你自己的 C++ 代码，则需要来自 Epic 的引擎。如果也安装了 WASD Engine 的版本，请[指定使用 Epic 的引擎](../../../packages/gamedev/unreal/README.zh.md#what-the-user-installs)。之后，WASD Engine 的所有 Unreal 项目都使用该引擎。

## 创建人物

即使没有 Epic 账号，WASD Engine 也可以使用已完成面部绑定且带有纹理的本地 MetaHuman 预设。如果没有可用的预设，WASD Engine 通常会用 MakeHuman 创建人物。仅靠核心数据无法获得组装内置 MetaHuman 预设所需的全部源文件。

如果想使用云端绑定并获取最高 8K 的源纹理，请在游戏引擎设置的**高精度 MetaHuman**下选择**通过 Epic 启用**。启用此选项后，WASD Engine 会将预设人物的面部几何数据发送给 Epic 进行绑定。

## 分享和导出游戏

点击对话上方的**导出 / 分享**，即可在 WASD Engine 上发布游戏（放到探索页，或使用私密链接），或把它构建成 Windows、macOS 和网页版文件。发布包含你的电脑能做出的构建，发布说明会写明略去了哪些。

- **macOS** 游戏需要用 Mac 构建，可在搭载 Apple M2 或更新芯片且运行 macOS 15 或更高版本的 Mac 上运行。
- **Windows** 游戏可用 Windows 电脑构建，也可用装有 WASD Engine 版本的 Mac 构建。在 Mac 上构建的游戏需要支持 DirectX 12 的显卡。
- **网页版**游戏可用 Mac 或 Windows 电脑构建，玩家需要支持 WebGPU 的浏览器。来自 Epic 的 Unreal Engine 还需要它的浏览器部分，以及 [Epic 指南](https://dev.epicgames.com/documentation/unreal-engine/packaging-your-project-for-webassembly)指定的 Emscripten SDK。

第一次构建游戏时，Unreal 需要编译着色器，可能要花很长时间。手机版本和 WASD Engine 的多人游戏服务器只支持 Godot 游戏。

你用 Unreal Engine 导出的游戏包含 Unreal Engine 技术。[Epic 许可协议](https://www.unrealengine.com/en-US/eula/unreal)（包括其中的分成条款）适用于这些导出内容。请在分享或出售游戏前阅读该协议。如果你的游戏有制作人员名单，协议要求在其中写入两条声明，并填上游戏的名称和当前年份：

> [Product name] uses Unreal® Engine. Unreal® is a trademark or registered trademark of Epic Games, Inc. in the United States of America and elsewhere.
>
> Unreal® Engine, Copyright 1998 - xxxx, Epic Games, Inc. All rights reserved.

游戏在 WASD Engine 上的页面会显示这两条声明。
