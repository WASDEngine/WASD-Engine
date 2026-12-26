# Unreal Engine in WASD Engine

English | [中文](unreal-engine.zh.md)

**WASD Engine's optional build is a fork of Unreal Engine that WASD Engine maintains independently of Epic Games.** The desktop installer contains no copy of Unreal Engine.

## Choose Unreal Engine

Select **Unreal Engine** during setup or in **Settings → General → Game engines**. On an Apple silicon Mac running macOS 14 or later, or on a Windows x64 PC, WASD Engine uses its own build by default, even if you already have Unreal Engine installed. It leaves your other installation alone.

Read [Epic's license](https://www.unrealengine.com/en-US/eula/unreal). If you agree, choose **Accept and install** on the Unreal Engine card. WASD Engine downloads Unreal Engine, MetaHuman Creator Core Data, and what builds games for other systems in the background. You can make Blueprint games without an Epic account, the Epic Games Launcher or a compiler.

Projects with your own C++ code need a [separately configured installation](../../../packages/gamedev/unreal/README.md) of Unreal Engine from Epic, with Xcode on macOS or Visual Studio with C++ tools on Windows.

## Create people

Without an Epic account, WASD Engine can use a local MetaHuman preset that already has a facial rig and textures. If none is ready, it normally creates a character with MakeHuman. Core Data alone does not include all the sources needed to assemble stock MetaHumans.

For cloud rigging and texture sources up to 8K, choose **Enable with Epic** under **High-fidelity MetaHumans** in the game engine settings. This optional setting sends the stock character's face geometry to Epic for rigging.

## Share and export a game

Choose **Export / Share** above the conversation to release the game on WASD Engine, on Explore or with a private link, or to build it as files for Windows, macOS, and the Web. A release holds the builds that your computer can make, and its notes name the ones it left out.

- **macOS** games need a Mac to build. They run on Macs with an Apple M2 or later and macOS 15 or later.
- **Windows** games come from a Windows PC or a Mac. Those that a Mac builds need a graphics card with DirectX 12.
- **Web** games come from a Mac or a Windows PC, and players need a browser with WebGPU. An Unreal Engine from Epic needs its part for browsers and the Emscripten SDK that [Epic's guide](https://dev.epicgames.com/documentation/unreal-engine/packaging-your-project-for-webassembly) names.

The first build of a game can take a long time while Unreal compiles its shaders. Phones and WASD Engine's multiplayer servers work with Godot games only.

Games you export with Unreal Engine contain Unreal Engine technology. [Epic's license](https://www.unrealengine.com/en-US/eula/unreal), including its royalty terms, applies to those exports. Review it before you share or sell a game. If your game has credits, the license asks for two notices in them, with your game's name and the current year:

> [Product name] uses Unreal® Engine. Unreal® is a trademark or registered trademark of Epic Games, Inc. in the United States of America and elsewhere.
>
> Unreal® Engine, Copyright 1998 - xxxx, Epic Games, Inc. All rights reserved.

The game's page on WASD Engine shows both.
