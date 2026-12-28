---
kind: upgrade-guide
description: "WASD Engine 只运行自己的 Unreal Engine 构建版本，因此来自 Epic Games 的 Unreal Engine 和包含 C++ 代码的项目不再能在其中运行，engineRoot 和 engineVersion 也不再起作用。"
---

# WASD Engine 只运行自己的 Unreal Engine 构建版本

[English](guide.md) | 中文

## 变更

在 1.3.2 中，安装 WASD Engine 的自有构建版本之前，由来自 Epic Games 的 Unreal Engine 5.9 运行你的 Unreal 项目；设置了 `engineRoot` 的 profile 则始终使用所设的引擎。现在，WASD Engine 只运行自己的构建版本。

- 在你接受 Epic 的许可条款并装好该版本之前，任何 Unreal 项目都不能运行，即使电脑上有来自 Epic Games 的 Unreal Engine 也是如此。
- `unreal` 条目的 `config` 中的 `engineRoot` 和 `engineVersion` 不再起作用。`ownBuildVersion` 必须以三个数字开头，例如 `5.9.0-wasd.2`。
- 该版本不带编译器。WASD Engine 会拒绝含有 C++ 代码的项目，无论代码属于项目还是插件，也会拒绝启用了该版本不包含的插件的项目。
- `unreal_project` 不再有 `cpp` 参数。仍传入它的调用会得到一个蓝图项目。
- Remote `gameEngines/installOwnBuild`、引擎视图的字段 `ownBuild`，以及 `needs` 的值 `engine`、`xcode` 和 `visualStudio` 都已移除。

如果你曾用来自 Epic Games 的 Unreal Engine 运行 Unreal 项目，或者有包含 C++ 代码的项目，此变更会影响你。

## 迁移

1. 在**设置 → 通用设置 → 游戏引擎**中，阅读 Unreal Engine 卡片上的 Epic 许可协议，并选择**接受并安装**；如果卡片写明已安装 5.9.0 版，则跳过此步。
2. 在 `$DSH_HOME/profiles/<profile>/cordis.patch.yml` 中，从 `unreal` 条目删除 `engineRoot` 和 `engineVersion`。桌面应用的这个文件是 `~/.wasdengine/profiles/desktop/cordis.patch.yml`。如果条目中只剩 `dataRoot: !!js dshHomePath('unreal')`，请删除整个条目。然后重启 WASD Engine。
3. 在 WASD Engine 之外，用 Unreal Editor 打开包含 C++ 代码的项目。要让这样的项目重新在 WASD Engine 中运行，请在该编辑器中用蓝图重做它的 C++ 逻辑，然后删除项目的 `Source` 文件夹、`.uproject` 文件中的 `Modules` 列表，以及 `Plugins` 文件夹中含有 C++ 代码的插件。
4. 可以删除 `$DSH_HOME/unreal`（桌面应用为 `~/.wasdengine/unreal`）中的 `plugin` 和 `payload` 文件夹。它们保存着早期版本为来自 Epic Games 的引擎编译的插件。

要确认迁移成功，请检查 Unreal Engine 卡片是否写明已安装 5.9.0 版，且它是 WASD Engine 自己的版本。
