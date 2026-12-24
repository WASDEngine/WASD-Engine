---
kind: upgrade-guide
description: "在搭载 Apple 芯片的 Mac 和 Windows x64 电脑上，即使已安装 Epic 的引擎，engineRoot 为空的配置也会优先使用可用的 Unreal 自有构建版本。"
---

# 在 Mac 和 Windows 上为 C++ 项目选择 Unreal Engine

[English](guide.md) | 中文

## 变更

以前，`engineRoot` 为空时会优先使用 Epic 的 Unreal Engine，在 Mac 上配合 Xcode，在 Windows 上配合 Visual Studio。现在，在搭载 Apple 芯片的 Mac 和 Windows x64 电脑上，如果 WASD Engine 有已安装或可下载的自有构建版本，就会优先使用它。该版本包含 MetaHuman Creator 和 Core Data，支持用蓝图制作游戏。含有 C++ 代码或自有版本未包含的插件的项目仍需要外部引擎。

## 迁移

只使用内置插件的蓝图项目可以保留默认配置。若要继续为某个配置使用外部引擎，请按以下步骤操作。

1. 在配置的 `cordis.patch.yml` 文件中找到 `unreal` 行的 `config`，将 `engineRoot` 设为包含 `Engine` 的文件夹的绝对路径，例如 Windows 上的 `C:\Program Files\Epic Games\UE_5.9` 或 Mac 上的 `/Users/Shared/Epic Games/UE_5.9`。
2. 用该配置重启 WASD Engine。在**设置 → 通用 → 游戏引擎**中，确认 Unreal 卡片显示已安装的版本号，且没有自有构建版本标记。
