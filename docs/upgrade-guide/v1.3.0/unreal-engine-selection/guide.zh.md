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

1. 在 `$DSH_HOME/profiles/<profile>/cordis.patch.yml` 中加入下面的条目，将 `engineRoot` 设为包含 `Engine` 的文件夹的绝对路径。桌面应用的这个文件是 `~/.wasdengine/profiles/desktop/cordis.patch.yml`。patch 会替换该行的整个 `config`，所以请照样保留 `dataRoot`。缺少它时插件不会加载，Unreal 工具也会消失。

   ```yaml
   - id: unreal
     config:
       dataRoot: !!js dshHomePath('unreal')
       engineRoot: '/Users/Shared/Epic Games/UE_5.9'
   ```

   Windows 路径也要用单引号括起来，例如 `'C:\Program Files\Epic Games\UE_5.9'`。在双引号中，YAML 会把反斜杠当作转义符。如果文件中已有 `unreal` 条目，只需在它的 `config` 中加入 `engineRoot`。
2. 用该配置重启 WASD Engine。在**设置 → 通用 → 游戏引擎**中，确认 Unreal 卡片显示已安装的版本号，且没有自有构建版本标记。
