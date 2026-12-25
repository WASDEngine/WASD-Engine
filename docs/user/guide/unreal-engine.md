# Unreal Engine in WASD Engine

English | [中文](unreal-engine.zh.md)

**WASD Engine's optional build is a fork of Unreal Engine that WASD Engine maintains independently of Epic Games.** The desktop installer contains no copy of Unreal Engine.

## Choose Unreal Engine

Select **Unreal Engine** during setup or in **Settings → General → Game engines**. On an Apple silicon Mac running macOS 14 or later, or on a Windows x64 PC, WASD Engine uses its own build by default, even if you already have Unreal Engine installed. It leaves your other installation alone.

Read [Epic's license](https://www.unrealengine.com/en-US/eula/unreal). If you agree, choose **Accept and install** on the Unreal Engine card. WASD Engine downloads Unreal Engine and MetaHuman Creator Core Data in the background. You can make Blueprint games without an Epic account, the Epic Games Launcher or a compiler.

Projects with your own C++ code need a [separately configured installation](../../../packages/gamedev/unreal/README.md) of Unreal Engine from Epic, with Xcode on macOS or Visual Studio with C++ tools on Windows.

## Create people

Without an Epic account, WASD Engine can use a local MetaHuman preset that already has a facial rig and textures. If none is ready, it normally creates a character with MakeHuman. Core Data alone does not include all the sources needed to assemble stock MetaHumans.

For cloud rigging and texture sources up to 8K, choose **Enable with Epic** under **High-fidelity MetaHumans** in the game engine settings. This optional setting sends the stock character's face geometry to Epic for rigging.

## Export a game

Games you export with Unreal Engine contain Unreal Engine technology. [Epic's license](https://www.unrealengine.com/en-US/eula/unreal), including its royalty terms, applies to those exports. Review it before you share or sell a game.
