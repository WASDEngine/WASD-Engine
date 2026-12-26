---
kind: upgrade-guide
description: "WASD Engine 会在 Epic Games 的 Unreal Engine 之外提供自有构建版本；用户安装它之后，未设置 engineRoot 的 profile 不再能打开 C++ 项目。"
---

# 为 C++ 项目继续使用 Epic 的 Unreal Engine

[English](guide.md) | 中文

## 变更

在 1.3.1 中，`engineRoot` 为空时使用来自 Epic Games 的 Unreal Engine 5.9，在 Mac 上配合 Xcode，在 Windows 上配合 Visual Studio，WASD Engine 不提供自有构建版本。现在，在搭载 Apple 芯片的 Mac 和 Windows x64 电脑上，引导中的 Unreal Engine 卡片和**设置 → 通用 → 游戏引擎**还会提供 WASD Engine 的自有构建版本，它包含 MetaHuman Creator，不需要编译器。

- 在你选择**接受并安装**之前，一切不变。该版本下载期间以及下载失败后，你的项目仍由 Epic 的引擎运行。
- 该版本安装完成后，`engineRoot` 为空的 profile 中的所有 Unreal 项目都由它运行。它拒绝含有 C++ 代码或启用了它不包含的插件的项目，Epic 的引擎也不会再自动运行。
- 设置了 `engineRoot` 时，仍只使用该引擎，WASD Engine 不提供其他引擎。

如果你安装 WASD Engine 的自有构建版本，并且有这样的项目，此变更会影响你。

## 迁移

只使用内置插件的蓝图项目无需改动。要让某个 profile 继续使用 Epic 的引擎，请按以下步骤操作；安装 WASD Engine 的自有构建版本之前或之后都可以。

1. 在 `$DSH_HOME/profiles/<profile>/cordis.patch.yml` 中加入下面的条目，将 `engineRoot` 设为包含 `Engine` 的文件夹的绝对路径。桌面应用的这个文件是 `~/.wasdengine/profiles/desktop/cordis.patch.yml`。patch 会替换该行的整个 `config`，所以请照样保留 `dataRoot`。缺少它时插件不会加载，Unreal 工具也会消失。

   ```yaml
   - id: unreal
     config:
       dataRoot: !!js dshHomePath('unreal')
       engineRoot: '/Users/Shared/Epic Games/UE_5.9'
   ```

   Windows 路径也要用单引号括起来，例如 `'C:\Program Files\Epic Games\UE_5.9'`。在双引号中，YAML 会把反斜杠当作转义符。如果文件中已有 `unreal` 条目，只需在它的 `config` 中加入 `engineRoot`。
2. 用该 profile 重启 WASD Engine。在**设置 → 通用 → 游戏引擎**中，确认 Unreal Engine 显示你的引擎的版本号，且不再提到 WASD Engine 的自有构建版本。

要改回使用 WASD Engine 的自有构建版本，请删除 `engineRoot` 并重启 WASD Engine。
