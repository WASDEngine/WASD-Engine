# 在 WASD Engine 中使用 Unreal Engine

[English](unreal-engine.md) | 中文

**WASD Engine 提供的可选版本是 Unreal Engine 的一个分支，由 WASD Engine 独立于 Epic Games 维护。** 桌面应用的安装包不含 Unreal Engine。

## 选择 Unreal Engine

在初次设置时或在**设置 → 通用设置 → 游戏引擎**中选择 **Unreal Engine**。在运行 macOS 14 或更高版本且搭载 Apple 芯片的 Mac 上，以及 Windows x64 电脑上，即使你已经安装了 Unreal Engine，WASD Engine 也默认使用自己的版本，不会改动原有的安装。

请阅读 [Epic 许可协议](https://www.unrealengine.com/en-US/eula/unreal)。如果同意，请在 Unreal Engine 卡片上选择**接受并安装**。WASD Engine 会在后台下载 Unreal Engine 和 MetaHuman Creator 核心数据。你无需 Epic 账号、Epic Games 启动器或编译器就能用蓝图制作游戏。

如果项目包含你自己的 C++ 代码，请[单独配置](../../../packages/gamedev/unreal/README.zh.md)从 Epic 安装的 Unreal Engine。你还需要在 macOS 上安装 Xcode，或在 Windows 上安装带有 C++ 工具的 Visual Studio。

## 创建人物

即使没有 Epic 账号，WASD Engine 也可以使用已完成面部绑定且带有纹理的本地 MetaHuman 预设。如果没有可用的预设，WASD Engine 通常会用 MakeHuman 创建人物。仅靠核心数据无法获得组装内置 MetaHuman 预设所需的全部源文件。

如果想使用云端绑定并获取最高 8K 的源纹理，请在游戏引擎设置的**高精度 MetaHuman**下选择**通过 Epic 启用**。启用此选项后，WASD Engine 会将预设人物的面部几何数据发送给 Epic 进行绑定。

## 导出游戏

你用 Unreal Engine 导出的游戏包含 Unreal Engine 技术。[Epic 许可协议](https://www.unrealengine.com/en-US/eula/unreal)（包括其中的分成条款）适用于这些导出内容。请在分享或出售游戏前阅读该协议。
